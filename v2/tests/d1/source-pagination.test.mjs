/** Integration check using the hosted application's installed workerd/D1 emulator. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {handleV2} from '../../server/app.mjs';

const requireHosted=createRequire(new URL('../../../platform/hosted/package.json',import.meta.url));
const {Miniflare}=requireHosted('miniflare');

test('D1 serves both pages of the unlinked-post filter',async t=>{
 const emulator=new Miniflare({
  modules:true,script:'export default {fetch(){return new Response()}}',
  compatibilityDate:'2025-11-01',d1Databases:['DB'],r2Buckets:['BUCKET'],port:0
 });
 t.after(()=>emulator.dispose());
 const env=await emulator.getBindings();
 const schema=await readFile(new URL('../../db/schema.sql',import.meta.url),'utf8');
 for(const sql of schema.split(';').map(statement=>statement.trim()).filter(Boolean))await env.DB.prepare(sql).run();
 const origin='https://fixture.example.test';
 const signup=await handleV2(new Request(origin+'/api/v2/auth/signup',{
  method:'POST',headers:{origin,'content-type':'application/json'},
  body:JSON.stringify({email:'paging@example.test',password:'disposable test account'})
 }),env);
 assert.equal(signup.status,201);
 const {shop}=await signup.json();
 const cookie=signup.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
 const statements=[],expected=[],stamp='2026-12-20T09:00:00.000Z';
 const idFor=i=>'10000000-0000-4000-8000-'+String(i).padStart(12,'0');
 for(let i=0;i<39;i++){
  const id=idFor(i),metadata=i===11?{productIds:[idFor(1)]}:{};
  statements.push(env.DB.prepare(`INSERT INTO v2_sources
   (id,shop_id,provider,external_id,canonical_url,metadata_json,created_at,updated_at)
   VALUES(?,?,'instagram',?,?,?,?,?)`).bind(id,shop.id,'Post'+i,'https://www.instagram.com/p/Fixture'+i+'/',JSON.stringify(metadata),stamp,stamp));
  if(i<11)statements.push(env.DB.prepare("INSERT INTO v2_products(id,shop_id,title,created_at,updated_at) VALUES(?,?,'Fixture',?,?)").bind(id,shop.id,stamp,stamp));
  else if(i!==11)expected.push(id);
 }
 await env.DB.batch(statements);
 const page=async(cursor='')=>{
  const url=origin+'/api/v2/shops/'+shop.id+'/sources?link=unlinked'+(cursor?'&cursor='+cursor:'');
  const response=await handleV2(new Request(url,{headers:{cookie}}),env);
  assert.equal(response.status,200,await response.clone().text());
  return response.json();
 };
 const first=await page(),last=await page(first.pageInfo.nextCursor);
 assert.equal(first.summary.totalCaptured,39);
 assert.equal(first.summary.totalMatching,27);
 assert.deepEqual(first.sources.map(source=>source.id),expected.slice(0,25));
 assert.deepEqual(last.sources.map(source=>source.id),expected.slice(25));
 assert.equal(last.pageInfo.hasMore,false);
});
