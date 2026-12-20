import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {checkActivity} from '../dress-activity-fixture.mjs';
import {mergeFixture} from '../merge-fixture.mjs';

const requireHosted=createRequire(new URL('../../../platform/hosted/package.json',import.meta.url));
const {Miniflare}=requireHosted('miniflare');

test('D1 returns scoped, ranked dress activity with published and historical titles',async t=>{
  const emulator=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',
    compatibilityDate:'2025-11-01',d1Databases:['DB'],r2Buckets:['BUCKET'],port:0});
  t.after(()=>emulator.dispose());
  const env=await emulator.getBindings();
  const schema=await readFile(new URL('../../db/schema.sql',import.meta.url),'utf8');
  for(const sql of schema.split(';').map(s=>s.trim()).filter(Boolean))await env.DB.prepare(sql).run();
  await checkActivity(await mergeFixture(env));
});
