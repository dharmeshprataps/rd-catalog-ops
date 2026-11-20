import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { handleInstagramImportRequest, instagramProfile } from '../platform/backend/instagram-jobs.mjs';
import { handlePlatformRequest } from '../platform/backend/service.mjs';
import { createD1Repository } from '../platform/backend/repository.mjs';
const base='https://catalog.example',secret='x'.repeat(64),migrationRoot=new URL('../platform/hosted/drizzle/',import.meta.url);
const migrations=(await Promise.all((await readdir(migrationRoot)).filter(name=>name.endsWith('.sql')).sort().map(name=>readFile(new URL(name,migrationRoot),'utf8')))).join('\n');
const input=(extra={})=>({profileUrl:'https://instagram.com/prateekandchander/?utm_source=share',limit:100,requestId:randomUUID(),...extra});
const box=(type,body)=>{const header=Buffer.alloc(8);header.writeUInt32BE(body.length+8);header.write(type,4);return Buffer.concat([header,body]);};
const handler=Buffer.alloc(12);handler.write('vide',8);
const video=Buffer.concat([box('ftyp',Buffer.from('isom\0\0\0\0mp42','binary')),box('moov',Buffer.concat([box('mvhd',Buffer.alloc(20)),box('trak',box('mdia',box('hdlr',handler)))])),box('mdat',Buffer.alloc(4096))]);
const plan=(count=1)=>({schema:'rdai.instagram-intake-plan',version:1,batchId:'profile-test',requiresOwnerReview:true,commercialFacts:'unconfirmed',media:'source-links-only; upload and review covers separately',requests:Array.from({length:count},(_,i)=>({source:{kind:'instagram-reel',url:`https://www.instagram.com/reel/Source${i}/`,unitKey:'outfit:one'},draft:{title:`Garment ${i}`,description:'An observed garment',colour:'Pink',category:'Lehenga'},requestId:randomUUID()})),provenance:[]});
async function fixture(t){
 const db=new DatabaseSync(':memory:');db.exec(migrations);t.after(()=>db.close());let time=Date.parse('2026-11-16T00:00:00Z'),failPut=false,queryCount=0;const objects=new Map();
 const DB={prepare(sql){let args=[];const statement={bind(...values){args=values;return statement;},async first(){queryCount++;return db.prepare(sql).get(...args)||null;},async all(){queryCount++;return{results:db.prepare(sql).all(...args)};},async run(){queryCount++;return statement.runSync();},runSync(){return{meta:{changes:db.prepare(sql).run(...args).changes}};}};return statement;},async batch(statements){queryCount++;db.exec('BEGIN IMMEDIATE');try{const results=statements.map(s=>s.runSync());db.exec('COMMIT');return results;}catch(error){db.exec('ROLLBACK');throw error;}}};
 const env={DB,TRYON_BRIDGE_SECRET:secret,INSTAGRAM_ALLOWED_SHOPS:'test-shop,second-shop',BUCKET:{async put(key,bytes){if(failPut)throw Error('private provider fault');objects.set(key,new Uint8Array(bytes));},async get(key){return objects.has(key)?{body:objects.get(key)}:null;}}},repository=createD1Repository(DB),options={now:()=>new Date(time)};
 const raw=(path,{method='GET',data,user='owner',origin=base,headers={},body}={})=>{headers={...headers};if(user)headers['oai-authenticated-user-id']=user;if(method!=='GET'&&origin!==null)headers.origin=origin;if(data!==undefined){headers['content-type']='application/json';body=JSON.stringify(data);}return new Request(`${base}/api/platform/${path}`,{method,headers,body});};
 const request=(path='',opts={})=>handleInstagramImportRequest(raw(`instagram-imports${path?'/'+path:''}`,opts),env,options);
 const platform=(path,opts={})=>handlePlatformRequest(raw(path,opts),env,options);
 const bridge=(path,data={})=>request(`bridge/${path}`,{method:'POST',user:null,origin:null,headers:{authorization:`Bearer ${secret}`},data});
 async function shop(user='owner',slug='test-shop'){const r=await platform('shop',{method:'POST',user,data:{name:slug,slug,whatsappNumber:'919876543210'}});assert.equal(r.status,201,await r.clone().text());return(await r.json()).shop;}
 await shop();await bridge('heartbeat',{available:true});
 async function create(data=input(),opts={}){const r=await request('',{method:'POST',data,...opts});assert.equal(r.status,201,await r.clone().text());return(await r.json()).job;}
 async function claim(){const r=await bridge('claim');assert.equal(r.status,200,await r.clone().text());return(await r.json()).job;}
 const asset=async(job,{assetKey=randomUUID(),bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP8z0AaYCJR/aiGUQ1DwwAAQWMBH6pE20QAAAAASUVORK5CYII=','base64')}={})=>{const body=new FormData();body.set('claimToken',job.claimToken);body.set('assetKey',assetKey);if(bytes[0]===137)body.set('photoOrigin','instagram-rendered-media');body.set('file',new Blob([bytes],{type:'image/png'}),'file.png');return request(`bridge/jobs/${job.id}/assets`,{method:'POST',user:null,origin:null,headers:{authorization:`Bearer ${secret}`},body});};
 return{db,env,repository,options,request,platform,bridge,shop,create,claim,asset,objects,now:()=>time,setTime(value){time=value;},setFailPut(value){failPut=value;},resetQueries(){queryCount=0;},get queryCount(){return queryCount;}};
}

test('profile URL validation rejects posts, foreign targets and credential-bearing URLs',()=>{
 assert.deepEqual(instagramProfile('https://instagram.com/My.Shop/?utm=tracking'),{handle:'my.shop',url:'https://www.instagram.com/my.shop/'});
 for(const value of ['@myshop','https://instagram.com/reel/Abc123/','https://evil.test/name/','http://instagram.com/shop','https://instagram.com:444/shop','https://u:p@instagram.com/shop','https://instagram.com/accounts/','https://instagram.com/shop/other','https://instagram.com/%2e%2e/'])assert.throws(()=>instagramProfile(value));
});
test('seller jobs require sign-in, own shop and same origin without per-shop approval',async(t)=>{
 const f=await fixture(t);assert.equal((await f.request('',{user:null})).status,401);assert.equal((await f.request('',{user:'unknown'})).status,404);
 for(const origin of [null,'https://evil.test','null'])assert.equal((await f.request('',{method:'POST',data:input(),origin})).status,403);
 assert.equal((await f.request('',{method:'POST',data:input(),headers:{'sec-fetch-site':'cross-site'}})).status,403);
 const result=await(await f.request()).json();assert.equal(result.capability.available,true);assert.equal(result.capability.approved,true);assert.equal(result.capability.workerOnline,true);assert.equal(result.jobs.length,0);
 f.env.INSTAGRAM_ALLOWED_SHOPS='';const allowed=await f.request('',{method:'POST',data:input()});assert.equal(allowed.status,201);const job=(await allowed.json()).job;
 assert.equal((await(await f.request()).json()).capability.requiresApproval,false);await f.request(`${job.id}/cancel`,{method:'POST',data:{}});
 f.env.INSTAGRAM_ALLOWED_SHOPS='test-shop';f.setTime(f.now()+46000);assert.equal((await(await f.request()).json()).capability.workerOnline,false);assert.equal((await f.request('',{method:'POST',data:input()})).status,503);
});
test('validated bounded requests reject commercial facts, unsafe URLs and shape injection before writes',async(t)=>{
 const f=await fixture(t);for(const data of [input({requestId:'bad'}),input({limit:0}),input({limit:101}),input({limit:1.5}),input({profileUrl:'https://localhost/secret'}),input({status:'published'}),input({ownerUserId:'other'}),input({html:'<script>'})])assert.equal((await f.request('',{method:'POST',data})).status,400);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM instagram_import_jobs').get().count,0);
});
test('request and active profile retries reuse durable jobs without replacing inputs or creating parallel work',async(t)=>{
 const f=await fixture(t),data=input(),one=await f.create(data);
 const replay=await f.request('',{method:'POST',data});assert.equal(replay.status,200);assert.equal((await replay.json()).job.id,one.id);
 const active=await f.request('',{method:'POST',data:input()});assert.equal(active.status,200);assert.equal((await active.json()).job.id,one.id);
 assert.equal((await f.request('',{method:'POST',data:{...data,limit:50}})).status,409);
 assert.equal((await f.request('',{method:'POST',data:input({profileUrl:'https://instagram.com/another/'})})).status,409);
 const list=await(await f.request()).json();assert.equal(list.jobs.length,1);for(const key of ['user_id','shop_id','claimToken','claim_token','input_hash'])assert.equal(Object.hasOwn(list.jobs[0],key),false);
 await f.shop('other','second-shop');assert.equal((await f.request(one.id,{user:'other'})).status,404);assert.equal((await(await f.request('',{user:'other'})).json()).jobs.length,0);
});
test('atomic claims produce one worker and cancelled claims cannot progress, upload or save drafts',async(t)=>{
 const f=await fixture(t),job=await f.create(),claims=await Promise.all([f.claim(),f.claim()]);assert.equal(claims.filter(Boolean).length,1);const claimed=claims.find(Boolean);assert.equal(claimed.id,job.id);
 assert.equal((await f.request('bridge/claim',{method:'POST',user:null,origin:null,data:{}})).status,401);
 assert.equal((await f.request(`${job.id}/cancel`,{method:'POST',data:{}})).status,200);
 assert.equal((await(await f.bridge(`jobs/${job.id}/progress`,{claimToken:claimed.claimToken,stage:'analyzing'})).json()).cancelled,true);
 assert.equal((await f.asset(claimed)).status,409);
 const completed=await f.bridge(`jobs/${job.id}/complete`,{claimToken:claimed.claimToken,plan:plan(),assets:[]});assert.equal((await completed.json()).cancelled,true);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products').get().count,0);
});
test('worker progress never regresses stage or counts and interrupted analysis is never reclaimed',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim();
 assert.equal((await f.bridge(`jobs/${claim.id}/progress`,{claimToken:claim.claimToken,stage:'analyzing',collected:5,analyzed:3,total:4})).status,200);
 await f.bridge(`jobs/${claim.id}/progress`,{claimToken:claim.claimToken,stage:'collecting',collected:2,analyzed:1});
 const current=(await(await f.request(claim.id)).json()).job;assert.equal(current.status,'analyzing');assert.equal(current.collected,5);assert.equal(current.analyzed,3);
 f.setTime(f.now()+120001);assert.equal((await(await f.request(claim.id)).json()).job.status,'failed');assert.equal(await f.claim(),null);
 assert.equal((await(await f.bridge(`jobs/${claim.id}/progress`,{claimToken:claim.claimToken})).json()).cancelled,true);
});
test('uploaded media uses durable content-bound receipts and canonical completion creates only private drafts',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim(),assetKey=randomUUID(),uploaded=await f.asset(claim,{assetKey});assert.equal(uploaded.status,200,await uploaded.clone().text());const media=(await uploaded.json()).media;
 const replay=await f.asset(claim,{assetKey});assert.equal((await replay.json()).media.id,media.id);assert.equal(f.objects.size,1);
 const resultPlan=plan(),payload={claimToken:claim.claimToken,plan:resultPlan,assets:[{requestId:resultPlan.requests[0].requestId,photoMediaId:media.id}]};
 const complete=await f.bridge(`jobs/${claim.id}/complete`,payload);assert.equal(complete.status,200,await complete.clone().text());const result=await complete.json();assert.equal(result.job.status,'completed');assert.equal(result.job.created,1);assert.equal(result.pending,false);
 const products=(await(await f.platform('products')).json()).products;assert.equal(products.length,1);assert.equal(products[0].status,'draft');assert.equal(products[0].factsConfirmed,false);assert.equal(products[0].price,'');assert.equal(products[0].photoMediaId,media.id);
 assert.equal((await f.platform(`media/${media.id}`,{user:null})).status,404);assert.equal((await f.platform(`media/${media.id}`)).status,200);
 const repeated=await f.bridge(`jobs/${claim.id}/complete`,payload);assert.equal(repeated.status,200);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products').get().count,1);
});
test('completion binds ordered photo galleries, cover choice and all associated Reels to private canonical drafts',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim(),media=[];
 for(const bytes of [undefined,undefined,video]){const response=await f.asset(claim,bytes?{bytes}:{});assert.equal(response.status,200,await response.clone().text());media.push((await response.json()).media);}
 const resultPlan=plan(),entry={requestId:resultPlan.requests[0].requestId,photoMediaIds:[media[0].id,media[1].id],coverMediaId:media[1].id,reels:[{mediaId:media[2].id,url:resultPlan.requests[0].source.url},{url:'https://www.instagram.com/reel/Second22/'}]};
 const payload={claimToken:claim.claimToken,plan:resultPlan,assets:[entry]},response=await f.bridge(`jobs/${claim.id}/complete`,payload);assert.equal(response.status,200,await response.clone().text());assert.equal((await response.json()).job.status,'completed');
 const product=(await(await f.platform('products')).json()).products[0];assert.equal(product.status,'draft');assert.equal(product.factsConfirmed,false);assert.equal(product.coverMediaId,media[1].id);assert.deepEqual(product.photoMediaIds,entry.photoMediaIds);assert.equal(product.reels.length,2);assert.equal(product.reels[0].mediaId,media[2].id);assert.equal(product.reels[1].url,'https://www.instagram.com/reel/Second22/');
 for(const item of media)assert.equal((await f.platform(`media/${item.id}`,{user:null})).status,404);
 assert.equal((await f.bridge(`jobs/${claim.id}/complete`,payload)).status,200);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products').get().count,1);
});
test('gallery completion rejects invalid shapes, foreign-job assets and type-confused references before draft writes',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim(),photo=(await(await f.asset(claim)).json()).media,clip=(await(await f.asset(claim,{bytes:video})).json()).media,resultPlan=plan();
 const valid={requestId:resultPlan.requests[0].requestId,photoMediaIds:[photo.id],coverMediaId:photo.id,reels:[{mediaId:clip.id,url:resultPlan.requests[0].source.url}]};
 const invalid=[{...valid,photoMediaId:photo.id},{...valid,photoMediaIds:Array.from({length:25},()=>randomUUID())},{...valid,photoMediaIds:[photo.id,photo.id]},{...valid,coverMediaId:randomUUID()},{...valid,photoMediaIds:[clip.id],coverMediaId:clip.id},{...valid,reels:[{mediaId:photo.id}]},{...valid,reels:[{url:'https://evil.example/reel/Source0/'}]},{...valid,reels:[{url:valid.reels[0].url},{url:valid.reels[0].url+'?tracking=true'}]},{...valid,reels:[{mediaId:clip.id},{mediaId:clip.id}]},{...valid,photoMediaIds:[randomUUID()],coverMediaId:null}];
 for(const entry of invalid){const response=await f.bridge(`jobs/${claim.id}/complete`,{claimToken:claim.claimToken,plan:resultPlan,assets:[entry]});assert.equal(response.status,400,await response.clone().text());assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products').get().count,0);}
});
test('a later profile import cannot replace a seller-edited gallery on an existing canonical garment',async(t)=>{
 const f=await fixture(t);await f.create();const firstClaim=await f.claim(),firstMedia=(await(await f.asset(firstClaim)).json()).media,resultPlan=plan(),binding={requestId:resultPlan.requests[0].requestId,photoMediaIds:[firstMedia.id],coverMediaId:firstMedia.id,reels:[{url:resultPlan.requests[0].source.url}]};
 assert.equal((await f.bridge(`jobs/${firstClaim.id}/complete`,{claimToken:firstClaim.claimToken,plan:resultPlan,assets:[binding]})).status,200);
 const original=(await(await f.platform('products')).json()).products[0];assert.equal((await f.platform(`products/${original.id}`,{method:'PATCH',data:{version:original.version,title:'Seller revised gallery'}})).status,200);
 f.setTime(f.now()+1000);await f.bridge('heartbeat',{available:true});await f.create();const nextClaim=await f.claim(),nextMedia=(await(await f.asset(nextClaim)).json()).media;
 const response=await f.bridge(`jobs/${nextClaim.id}/complete`,{claimToken:nextClaim.claimToken,plan:resultPlan,assets:[{...binding,photoMediaIds:[nextMedia.id],coverMediaId:nextMedia.id}]});assert.equal(response.status,200,await response.clone().text());const completed=await response.json();assert.equal(completed.job.created,0);assert.equal(completed.job.reused,1);
 const saved=(await(await f.platform('products')).json()).products[0];assert.equal(saved.title,'Seller revised gallery');assert.deepEqual(saved.photoMediaIds,[firstMedia.id]);assert.equal(saved.coverMediaId,firstMedia.id);
});
test('asset retry resumes failed storage PUT without duplicating media; invalid bytes never reserve storage',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim(),assetKey=randomUUID();f.setFailPut(true);const failed=await f.asset(claim,{assetKey});assert.equal(failed.status,503);assert.equal((await failed.text()).includes('provider'),false);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM media').get().count,1);
 f.setFailPut(false);assert.equal((await f.asset(claim,{assetKey})).status,200);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM media').get().count,1);
 assert.equal((await f.asset(claim,{bytes:Buffer.from('not an image')})).status,415);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM media').get().count,1);
});
test('completion validates the entire plan and cross-job media before creating any drafts',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim(),resultPlan=plan(2);
 const invalid=structuredClone(resultPlan);invalid.requests[1].draft.price='1000';assert.equal((await f.bridge(`jobs/${claim.id}/complete`,{claimToken:claim.claimToken,plan:invalid,assets:[]})).status,400);
 const duplicate=structuredClone(resultPlan);duplicate.requests[1].source=duplicate.requests[0].source;assert.equal((await f.bridge(`jobs/${claim.id}/complete`,{claimToken:claim.claimToken,plan:duplicate,assets:[]})).status,400);
 assert.equal((await f.bridge(`jobs/${claim.id}/complete`,{claimToken:claim.claimToken,plan:resultPlan,assets:[{requestId:resultPlan.requests[0].requestId,photoMediaId:randomUUID()}]})).status,400);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products').get().count,0);
});
test('bounded completion chunks resume with identical results and preserve manually edited canonical products',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim(),resultPlan=plan(12),payload={claimToken:claim.claimToken,plan:resultPlan,assets:[]};
 const first=await f.bridge(`jobs/${claim.id}/complete`,payload);assert.equal(first.status,200,await first.clone().text());const partial=await first.json();assert.equal(partial.pending,true);assert.equal(partial.job.status,'applying');assert.equal(partial.job.created,2);
 assert.equal((await f.request(`${claim.id}/cancel`,{method:'POST',data:{}})).status,409);
 const changed=structuredClone(payload);changed.plan.requests[0].draft.title='Changed';assert.equal((await f.bridge(`jobs/${claim.id}/complete`,changed)).status,409);
 let final;for(let i=0;i<5;i++)final=await(await f.bridge(`jobs/${claim.id}/complete`,payload)).json();assert.equal(final.job.status,'completed');assert.equal(final.job.created,12);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products').get().count,12);
 const product=(await(await f.platform('products')).json()).products[0];assert.equal((await f.platform(`products/${product.id}`,{method:'PATCH',data:{version:product.version,title:'Seller corrected'}})).status,200);
 f.setTime(f.now()+1000);await f.bridge('heartbeat',{available:true});await f.create();const secondClaim=await f.claim(),secondPayload={...payload,claimToken:secondClaim.claimToken};
 let secondFinal;for(let i=0;i<6;i++)secondFinal=await(await f.bridge(`jobs/${secondClaim.id}/complete`,secondPayload)).json();assert.equal(secondFinal.job.created,0);assert.equal(secondFinal.job.reused,12);
 assert.equal((await f.repository.getProduct(product.id,product.shopId||f.db.prepare('SELECT id FROM shops').get().id)).title,'Seller corrected');assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products').get().count,12);
});
test('shops queue independently while claims serialize account work and retain per-shop quotas',async(t)=>{
 const f=await fixture(t);await f.create();await f.shop('other','second-shop');assert.equal((await f.request('',{method:'POST',user:'other',data:input()})).status,201);
 const claims=await Promise.all([f.claim(),f.claim()]);assert.equal(claims.filter(Boolean).length,1);const claimed=claims.find(Boolean);await f.bridge(`jobs/${claimed.id}/fail`,{claimToken:claimed.claimToken,error:'private raw log secret'});assert.equal(f.db.prepare('SELECT error FROM instagram_import_jobs WHERE id=?').get(claimed.id).error.includes('secret'),false);
 const next=await f.claim();assert.notEqual(next.id,claimed.id);await f.bridge(`jobs/${next.id}/fail`,{claimToken:next.claimToken,error:'analysis-failed'});
 await f.create();const again=await f.claim();await f.bridge(`jobs/${again.id}/fail`,{claimToken:again.claimToken,error:'analysis-failed'});assert.equal((await f.request('',{method:'POST',data:input()})).status,429);
});
test('one post may yield multiple garment drafts without confusing product counts with post limits',async(t)=>{
 const f=await fixture(t);await f.create(input({limit:1}));const claim=await f.claim(),resultPlan=plan(2);resultPlan.requests[1].source={...resultPlan.requests[0].source,unitKey:'outfit:two'};
 const result=await f.bridge(`jobs/${claim.id}/complete`,{claimToken:claim.claimToken,plan:resultPlan,assets:[]});assert.equal(result.status,200,await result.clone().text());assert.equal((await result.json()).job.created,2);
});
test('100-post import can still complete source-linked drafts when the shop media quota is full',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim(),shop=f.db.prepare('SELECT id FROM shops').get();
 const insert=f.db.prepare("INSERT INTO media(id,shop_id,object_key,mime_type,byte_size,kind,created_at) VALUES(?,?,?,'image/png',100,'photo','2026-11-15')");for(let i=0;i<100;i++){const id=randomUUID();insert.run(id,shop.id,id);}
 assert.equal((await f.asset(claim)).status,429);
 const resultPlan=plan(100),payload={claimToken:claim.claimToken,plan:resultPlan,assets:[],mediaWarning:true};let result;for(let i=0;i<50;i++){f.resetQueries();const response=await f.bridge(`jobs/${claim.id}/complete`,payload);assert.equal(response.status,200,await response.clone().text());assert.ok(f.queryCount<50,`Completion made ${f.queryCount} database round trips`);result=await response.json();}
 assert.equal(result.job.status,'completed');assert.equal(result.job.created,100);assert.equal(result.job.error,'');assert.match(result.job.mediaWarning,/original Instagram links/);assert.match(result.job.message,/media could not be copied/);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products WHERE status=\'draft\' AND facts_confirmed=0 AND photo_media_id IS NULL').get().count,100);
});
test('cancelling an asset PUT in flight leaves a private tracked object and cannot bind it',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim();let entered,release;const began=new Promise(resolve=>entered=resolve),done=new Promise(resolve=>release=resolve),original=f.env.BUCKET.put;
 f.env.BUCKET.put=async(...args)=>{entered();await done;return original(...args);};const pending=f.asset(claim);await began;
 const cancel=await f.request(`${claim.id}/cancel`,{method:'POST',data:{}});assert.equal(cancel.status,200);release();assert.equal((await pending).status,409);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM instagram_import_assets WHERE ready=0').get().count,1);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products').get().count,0);
 const media=f.db.prepare('SELECT id FROM media').get();assert.equal((await f.platform(`media/${media.id}`,{user:null})).status,404);
});
test('100 posts with four distinct garments each save 400 private drafts through bounded completion requests',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim(),resultPlan=plan(400);for(let i=0;i<400;i++)resultPlan.requests[i].source={kind:'instagram-reel',url:`https://www.instagram.com/reel/Source${Math.floor(i/4)}/`,unitKey:`outfit:${i%4}`};
 const tooMany=structuredClone(resultPlan);tooMany.requests.push(plan().requests[0]);assert.equal((await f.bridge(`jobs/${claim.id}/complete`,{claimToken:claim.claimToken,plan:tooMany,assets:[]})).status,400);
 const payload={claimToken:claim.claimToken,plan:resultPlan,assets:[]};let result;for(let i=0;i<200;i++){f.resetQueries();const response=await f.bridge(`jobs/${claim.id}/complete`,payload);assert.equal(response.status,200,await response.clone().text());assert.ok(f.queryCount<50);result=await response.json();}
 assert.equal(result.job.status,'completed');assert.equal(result.job.created,400);assert.equal(result.job.total,400);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products WHERE status=\'draft\' AND facts_confirmed=0').get().count,400);
});
test('a 100-asset result is validated in one query and each completion stays below the conservative subrequest budget',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim(),shop=f.db.prepare('SELECT id FROM shops').get(),resultPlan=plan(100),assets=[];
 for(let i=0;i<100;i++){
  const mediaId=randomUUID(),assetId=randomUUID();f.db.prepare("INSERT INTO media(id,shop_id,object_key,mime_type,byte_size,kind,created_at) VALUES(?,?,?,'image/png',100,'photo','2026-11-16')").run(mediaId,shop.id,mediaId);
  f.db.prepare('INSERT INTO instagram_import_assets(id,job_id,asset_key,media_id,content_hash,ready,created_at) VALUES(?,?,?,?,?,1,?)').run(assetId,claim.id,randomUUID(),mediaId,'a'.repeat(64),f.now());assets.push({requestId:resultPlan.requests[i].requestId,photoMediaId:mediaId});
 }
 f.resetQueries();const response=await f.bridge(`jobs/${claim.id}/complete`,{claimToken:claim.claimToken,plan:resultPlan,assets});assert.equal(response.status,200,await response.clone().text());assert.equal((await response.json()).job.created,2);assert.ok(f.queryCount<50,`${f.queryCount} completion database round trips`);
});
test('operator start is secret-authenticated and cannot select absent shops or spoof external owner IDs',async(t)=>{
 const f=await fixture(t),data={shopSlug:'test-shop',...input()};
 assert.equal((await f.request('bridge/start',{method:'POST',user:'owner',data})).status,401);
 assert.equal((await f.bridge('start',{...data,shopSlug:'missing-shop'})).status,404);
 assert.equal((await f.bridge('start',{...data,userId:'fake-owner'})).status,400);
 const response=await f.bridge('start',data);assert.equal(response.status,201,await response.clone().text());assert.equal(f.db.prepare('SELECT user_id FROM instagram_import_jobs').get().user_id,'owner');
});
test('concurrent completion never steals a held lock, duplicates drafts or permits cancellation while applying',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim(),resultPlan=plan(2),payload={claimToken:claim.claimToken,plan:resultPlan,assets:[]};let entered,release,blocked=false;const began=new Promise(resolve=>entered=resolve),done=new Promise(resolve=>release=resolve);
 const commit=f.repository.commitDraftIntake;f.options.repository={...f.repository,async commitDraftIntake(args){if(!blocked){blocked=true;entered();await done;}return commit(args);}};
 const first=f.bridge(`jobs/${claim.id}/complete`,payload);await began;f.setTime(f.now()+61000);
 const other=await f.bridge(`jobs/${claim.id}/complete`,payload);assert.equal(other.status,200);assert.equal((await other.json()).pending,true);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products').get().count,0);
 assert.equal((await f.request(`${claim.id}/cancel`,{method:'POST',data:{}})).status,409);release();const result=await first;assert.equal(result.status,200,await result.clone().text());assert.equal((await result.json()).job.created,2);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products').get().count,2);
});
test('progress heartbeats cannot keep an abandoned completion lock alive forever',async(t)=>{
 const f=await fixture(t);await f.create();const claim=await f.claim(),start=f.now();f.db.prepare("UPDATE instagram_import_jobs SET status='applying',apply_lock=?,apply_lock_at=? WHERE id=?").run(randomUUID(),start,claim.id);
 f.setTime(start+9*60000);assert.equal((await f.bridge(`jobs/${claim.id}/progress`,{claimToken:claim.claimToken})).status,200);
 f.setTime(start+10*60000+1);const result=await(await f.request(claim.id)).json();assert.equal(result.job.status,'failed');assert.match(result.job.error,/No automatic analysis retry/);assert.equal(await f.claim(),null);
});
test('operator provisioning, private import and the first real owner sign-in integrate without synthetic auth headers',async(t)=>{
 const f=await fixture(t);f.env.INSTAGRAM_ALLOWED_SHOPS+=''+',prepared-shop';const ownerEmail='Actual.Owner@Example.com',data={ownerEmail,name:'Private prepared collection',slug:'prepared-shop',instagramHandle:'prateekandchander'};
 assert.equal((await f.request('bridge/provision',{method:'POST',user:'owner',data})).status,401);
 assert.equal((await f.bridge('provision',{...data,instagramHandle:'invalid/profile'})).status,400);f.env.INSTAGRAM_ALLOWED_SHOPS='';
 const provision=await f.bridge('provision',data);assert.equal(provision.status,200,await provision.clone().text());const prepared=await provision.json();assert.equal(prepared.pending,true);assert.equal(prepared.shop.whatsappNumber,'');const placeholder=f.db.prepare('SELECT owner_user_id FROM shops WHERE id=?').get(prepared.shop.id).owner_user_id;assert.match(placeholder,/^pending-bootstrap:/);
 const started=await f.bridge('start',{shopSlug:data.slug,...input()});assert.equal(started.status,201,await started.clone().text());const job=(await started.json()).job;assert.equal(f.db.prepare('SELECT user_id FROM instagram_import_jobs WHERE id=?').get(job.id).user_id,placeholder);
 assert.equal((await f.request(job.id,{user:'wrong-account',headers:{'oai-authenticated-user-email':'another@example.com'}})).status,404);
 const owned=await f.request(job.id,{user:'real-sites-owner',headers:{'oai-authenticated-user-email':'actual.owner@example.com'}});assert.equal(owned.status,200,await owned.clone().text());assert.equal((await owned.json()).job.id,job.id);
 assert.equal(f.db.prepare('SELECT owner_user_id FROM shops WHERE id=?').get(prepared.shop.id).owner_user_id,'real-sites-owner');assert.equal((await f.request(job.id,{user:'impostor-account',headers:{'oai-authenticated-user-email':'actual.owner@example.com'}})).status,404);
 const edited=await f.platform('shop',{method:'PATCH',user:'real-sites-owner',headers:{'oai-authenticated-user-email':'actual.owner@example.com'},data:{name:'Seller corrected name',description:'Seller-owned edits'}});assert.equal(edited.status,200);
 const replay=await f.bridge('provision',data);assert.equal(replay.status,200);const result=await replay.json();assert.equal(result.shop.name,'Seller corrected name');assert.equal(result.shop.description,'Seller-owned edits');assert.equal(result.pending,false);assert.equal(JSON.stringify(result).toLowerCase().includes(ownerEmail.toLowerCase()),false);
 assert.equal((await f.bridge('provision',{...data,ownerEmail:'someone-else@example.com'})).status,409);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM shops WHERE slug=?').get(data.slug).count,1);
});
