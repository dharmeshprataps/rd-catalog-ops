import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {handleSellerAuthRequest} from '../platform/backend/seller-auth.mjs';
import {handlePlatformRequest} from '../platform/backend/service.mjs';
import {handleInstagramImportRequest} from '../platform/backend/instagram-jobs.mjs';
import {handleInsightsRequest} from '../platform/backend/insights.mjs';

const origin='https://catalog.example',secret='test-bridge-secret-that-is-longer-than-forty-eight-characters';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP8z0AaYCJR/aiGUQ1DwwAAQWMBH6pE20QAAAAASUVORK5CYII=','base64');
async function fixture(t){
  const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');t.after(()=>db.close());
  const directory=new URL('../platform/hosted/drizzle/',import.meta.url);
  for(const file of(await readdir(directory)).filter(file=>file.endsWith('.sql')).sort())db.exec(await readFile(new URL(file,directory),'utf8'));
  let now=Date.parse('2026-11-20T00:00:00Z');const objects=new Map();
  const DB={prepare(sql){let args=[];const statement={bind(...values){args=values;return statement;},async first(){return db.prepare(sql).get(...args)||null;},async all(){return{results:db.prepare(sql).all(...args)};},async run(){return statement.sync();},sync(){return{meta:{changes:db.prepare(sql).run(...args).changes}};}};return statement;},async batch(statements){db.exec('BEGIN IMMEDIATE');try{const result=statements.map(statement=>statement.sync());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}};
  const env={DB,TRYON_BRIDGE_SECRET:secret,BUCKET:{async put(key,body){objects.set(key,new Uint8Array(body));},async get(key){return objects.has(key)?{body:objects.get(key)}:null;}}},options={now:()=>new Date(now)};
  const raw=(path,{method='GET',data,cookie,slug,sitesId,sitesEmail,headers={},body,requestOrigin=origin}={})=>new Request(origin+'/api/platform/'+path,{method,headers:{...headers,...cookie?{cookie}:{},...slug?{'x-catalog-shop':slug}:{},...sitesId?{'oai-authenticated-user-id':sitesId}:{},...sitesEmail?{'oai-authenticated-user-email':sitesEmail}:{},...data!==undefined?{'content-type':'application/json'}:{},...!['GET','HEAD'].includes(method)&&requestOrigin?{origin:requestOrigin}:{},'user-agent':'Mozilla/5.0'},body:data===undefined?body:JSON.stringify(data)});
  const platform=(path,opts)=>handlePlatformRequest(raw(path,opts),env,options);
  const bridge=(path,data={},authorized=true)=>handleInstagramImportRequest(raw('instagram-imports/bridge/'+path,{method:'POST',data,headers:authorized?{authorization:`Bearer ${secret}`}:{}}),env,options);
  const auth=(path,data,cookie)=>handleSellerAuthRequest(raw('auth/'+path,{method:'POST',data,cookie}),env,options);
  const cookieFrom=response=>response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  const register=async(email='seller@example.test',inviteToken)=>{const response=await auth('signup',{email,password:'Simple passphrase 123',...inviteToken?{inviteToken}:{}});assert.ok(response.ok,await response.clone().text());return{...(await response.json()),cookie:cookieFrom(response),email,password:'Simple passphrase 123'};};
  const login=async(account,inviteToken)=>{const response=await auth('login',{email:account.email,password:account.password,...inviteToken?{inviteToken}:{}});assert.ok(response.ok,await response.clone().text());return{...account,...await response.json(),cookie:cookieFrom(response)};};
  const shop=async(slug,sitesId=slug+'-legacy')=>{const response=await platform('shop',{method:'POST',sitesId,data:{name:slug,slug,whatsappNumber:'919876543210'}});assert.equal(response.status,201,await response.clone().text());return(await response.json()).shop;};
  const invite=async(slug,email)=>{const response=await bridge('seller-invite',{shopSlug:slug,email,requestId:randomUUID()});assert.ok(response.ok,await response.clone().text());return response.json();};
  const insights=(cookie,slug)=>handleInsightsRequest(raw('insights?days=7',{cookie,slug}),env,options);
  const metrics=(data,cookie)=>handleInsightsRequest(raw('metrics/events',{method:'POST',data,cookie}),env,options);
  const imports=(cookie,slug)=>handleInstagramImportRequest(raw('instagram-imports',{cookie,slug}),env,options);
  return{db,env,platform,bridge,auth,register,login,shop,invite,insights,metrics,imports,objects,setTime(value){now=value;}};
}

test('a signed-in password account opens the exact invited shop and never falls through to another shop',async t=>{
  const f=await fixture(t),one=await f.shop('first-shop'),two=await f.shop('second-shop'),third=await f.shop('third-shop');
  let seller=await f.register();seller=await f.login(seller,(await f.invite(one.slug,seller.email)).inviteToken);seller=await f.login(seller,(await f.invite(two.slug,seller.email)).inviteToken);
  const session=await f.platform('session',{cookie:seller.cookie,slug:two.slug,sitesId:'third-shop-legacy',sitesEmail:'other@example.test'});assert.equal(session.status,200);const data=await session.json();
  assert.equal(data.shop.id,two.id);assert.equal(data.user.method,'password');assert.match(data.user.id,/^password:/);assert.deepEqual(new Set(data.shops.map(shop=>shop.id)),new Set([one.id,two.id]));
  const denied=await f.platform('session',{cookie:seller.cookie,slug:third.slug});assert.equal(denied.status,404);assert.equal((await f.platform('products',{cookie:seller.cookie,slug:third.slug})).status,404);
  const defaultShop=await(await f.platform('session',{cookie:seller.cookie})).json();assert.equal(defaultShop.shop.id,one.id,'Equal membership timestamps use a stable shop-slug tie-break');
  assert.equal((await f.platform('products',{cookie:seller.cookie,slug:'UPPERCASE'})).status,400);
});

test('matching an unverified signup email cannot claim a prepared shop or disclose its private drafts',async t=>{
  const f=await fixture(t),email='intended-owner@example.test';
  const prepared=await f.bridge('provision',{ownerEmail:email,name:'Prepared boutique',slug:'prepared-shop',instagramHandle:'prepared_shop'});assert.equal(prepared.status,200);const shop=(await prepared.json()).shop;
  const seller=await f.register(email),session=await(await f.platform('session',{cookie:seller.cookie})).json();assert.equal(session.shop,null);assert.deepEqual(session.shops,[]);
  assert.equal((await f.platform('products',{cookie:seller.cookie,slug:shop.slug})).status,404);
  assert.equal(f.db.prepare('SELECT claimed_user_id FROM seller_bootstraps WHERE shop_id=?').get(shop.id).claimed_user_id,null);
  assert.match(f.db.prepare('SELECT owner_user_id FROM shops WHERE id=?').get(shop.id).owner_user_id,/^pending-bootstrap:/);
  const allowed=await f.login(seller,(await f.invite(shop.slug,email)).inviteToken);assert.equal((await(await f.platform('session',{cookie:allowed.cookie,slug:shop.slug})).json()).shop.id,shop.id);
});

test('members edit database products, shop details and private media only within an assigned shop',async t=>{
  const f=await fixture(t),own=await f.shop('owned-shop'),foreign=await f.shop('foreign-shop');let seller=await f.register();seller=await f.login(seller,(await f.invite(own.slug,seller.email)).inviteToken);
  const create=await f.platform('products',{method:'POST',cookie:seller.cookie,slug:own.slug,data:{title:'Private embroidery details'}});assert.equal(create.status,201,await create.clone().text());const product=(await create.json()).product;
  const edit=await f.platform('products/'+product.id,{method:'PATCH',cookie:seller.cookie,slug:own.slug,data:{version:product.version,title:'Updated in database'}});assert.equal(edit.status,200);
  assert.equal(f.db.prepare('SELECT title FROM products WHERE id=?').get(product.id).title,'Updated in database');
  assert.equal((await f.platform('products/'+product.id,{method:'PATCH',cookie:seller.cookie,slug:foreign.slug,data:{version:2,title:'Cross-shop edit'}})).status,404);
  const settings=await f.platform('shop',{method:'PATCH',cookie:seller.cookie,slug:own.slug,data:{description:'Database-backed shop details'}});assert.equal(settings.status,200);assert.equal(f.db.prepare('SELECT description FROM shops WHERE id=?').get(own.id).description,'Database-backed shop details');
  const body=new FormData();body.set('file',new Blob([png],{type:'image/png'}),'synthetic.png');const upload=await f.platform('uploads',{method:'POST',cookie:seller.cookie,slug:own.slug,body});assert.equal(upload.status,201,await upload.clone().text());const media=(await upload.json()).media;
  const privateImage=await f.platform('media/'+media.id,{cookie:seller.cookie});assert.equal(privateImage.status,200);assert.deepEqual(Buffer.from(await privateImage.arrayBuffer()),png);
  assert.equal((await f.platform('media/'+media.id)).status,404);
  const stranger=await f.register('stranger@example.test');assert.equal((await f.platform('media/'+media.id,{cookie:stranger.cookie,slug:own.slug})).status,404);
  f.db.prepare('DELETE FROM shop_memberships WHERE shop_id=? AND user_id=?').run(own.id,seller.user.id);
  assert.equal((await f.platform('media/'+media.id,{cookie:seller.cookie})).status,404,'Revoked access withdraws private media immediately');
  assert.equal((await f.platform('products',{cookie:seller.cookie,slug:own.slug})).status,404);
  assert.equal((await f.platform('products',{method:'POST',cookie:seller.cookie,slug:own.slug,data:{title:'No CSRF'},requestOrigin:'https://evil.example'})).status,403);
});

test('imports and insights use the selected member shop while private bridge commands still require their credential',async t=>{
  const f=await fixture(t),own=await f.shop('member-shop'),other=await f.shop('other-shop');let seller=await f.register();seller=await f.login(seller,(await f.invite(own.slug,seller.email)).inviteToken);
  assert.equal((await f.imports(seller.cookie,own.slug)).status,200);assert.equal((await f.imports(seller.cookie,other.slug)).status,404);
  assert.equal((await f.platform('sources',{cookie:seller.cookie,slug:own.slug})).status,200);
  assert.equal((await f.platform('sources',{cookie:seller.cookie,slug:other.slug})).status,404);
  assert.equal((await f.platform('sources',{slug:own.slug})).status,401);
  const report=await f.insights(seller.cookie,own.slug);assert.equal(report.status,200,await report.clone().text());assert.equal((await f.insights(seller.cookie,other.slug)).status,404);
  assert.equal((await f.bridge('seller-invite',{shopSlug:other.slug,email:seller.email},false)).status,401);
  const event={shopSlug:own.slug,sessionId:randomUUID(),events:[{id:randomUUID(),kind:'visit'}]};
  // Metrics must use the same clock as sign-in so the member session stays valid.
  const metrics=await f.metrics(event,seller.cookie);
  assert.equal(metrics.status,202);assert.deepEqual(await metrics.json(),{accepted:0,ignored:1});
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM metric_sessions WHERE shop_id=?').get(own.id).count,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM metric_events WHERE shop_id=?').get(own.id).count,0);
});
