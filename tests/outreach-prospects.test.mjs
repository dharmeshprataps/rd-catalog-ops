import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {handleInstagramImportRequest} from '../platform/backend/instagram-jobs.mjs';
import {handleProspectPreview} from '../platform/backend/outreach-prospects.mjs';
import {handlePlatformRequest} from '../platform/backend/service.mjs';

const base='https://catalog.example',secret='z'.repeat(64);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP8z0AaYCJR/aiGUQ1DwwAAQWMBH6pE20QAAAAASUVORK5CYII=','base64');
const plan=(count=1)=>({schema:'rdai.instagram-intake-plan',version:1,batchId:'prospect-test',requiresOwnerReview:true,commercialFacts:'unconfirmed',media:'source-links-only; upload and review covers separately',requests:Array.from({length:count},(_,i)=>({source:{kind:'instagram-reel',url:`https://www.instagram.com/reel/Prospect${i}/`,unitKey:'one'},draft:{title:`Observed outfit ${i}`,description:'Observed embroidery',colour:'Pink',category:'Lehenga'},requestId:randomUUID()})),provenance:[]});
async function fixture(t){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');t.after(()=>db.close());const directory=new URL('../platform/hosted/drizzle/',import.meta.url);for(const file of(await readdir(directory)).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile(new URL(file,directory),'utf8'));
 let time=Date.parse('2026-11-20T00:00:00Z'),queries=0;const objects=new Map();
 const DB={prepare(sql){let values=[];const s={bind(...args){values=args;return s;},async first(){queries++;return db.prepare(sql).get(...values)||null;},async all(){queries++;return{results:db.prepare(sql).all(...values)};},async run(){queries++;return s.sync();},sync(){return{meta:{changes:db.prepare(sql).run(...values).changes}};}};return s;},async batch(statements){queries++;db.exec('BEGIN IMMEDIATE');try{const results=statements.map(s=>s.sync());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const env={DB,TRYON_BRIDGE_SECRET:secret,INSTAGRAM_ALLOWED_SHOPS:'',BUCKET:{async put(key,bytes){objects.set(key,new Uint8Array(bytes));},async get(key){const bytes=objects.get(key);return bytes?{body:bytes}:null;}}};
 const request=(path,data={},authorized=true)=>new Request(`${base}/api/platform/instagram-imports/bridge/${path}`,{method:'POST',headers:{'content-type':'application/json',...(authorized?{authorization:`Bearer ${secret}`}:{})},body:JSON.stringify(data)});
 const bridge=(path,data={},authorized=true)=>handleInstagramImportRequest(request(path,data,authorized),env,{now:()=>new Date(time)});
 const prepare=async(handle='sample_shop',extra={})=>{const response=await bridge('prospects/prepare',{profileUrl:`https://www.instagram.com/${handle}/`,...extra});assert.ok([200,201].includes(response.status),await response.clone().text());return(await response.json()).prospect;};
 const preview=(token,media='',options={})=>handleProspectPreview(new Request(`${base}/api/storefront/v1/previews/${token}${media?'/media/'+media:''}`,options),env);
 const claim=async()=>{const r=await bridge('claim');assert.equal(r.status,200,await r.clone().text());return(await r.json()).job;};
 const upload=async job=>{const form=new FormData();form.set('claimToken',job.claimToken);form.set('assetKey',randomUUID());form.set('photoOrigin','instagram-rendered-media');form.set('file',new Blob([png],{type:'image/png'}),'synthetic.png');const r=await handleInstagramImportRequest(new Request(`${base}/api/platform/instagram-imports/bridge/jobs/${job.id}/assets`,{method:'POST',headers:{authorization:`Bearer ${secret}`},body:form}),env,{now:()=>new Date(time)});assert.equal(r.status,200,await r.clone().text());return(await r.json()).media;};
 const complete=async(job,result=plan(),media)=>{const payload={claimToken:job.claimToken,plan:result,assets:media?[{requestId:result.requests[0].requestId,photoMediaIds:[media.id],coverMediaId:media.id,reels:[{url:result.requests[0].source.url}]}]:[]};let output;for(let i=0;i<Math.ceil(result.requests.length/2);i++){queries=0;const r=await bridge(`jobs/${job.id}/complete`,payload);assert.equal(r.status,200,await r.clone().text());assert.ok(queries<50,`completion queries ${queries}`);output=await r.json();}return output;};
 return{db,env,objects,bridge,prepare,preview,claim,upload,complete,setTime(value){time=value;},get time(){return time;},get queries(){return queries;}};
}

test('operator prospect preparation validates inputs and is unavailable without the private bridge credential',async t=>{
 const f=await fixture(t);assert.equal((await f.bridge('prospects/prepare',{profileUrl:'https://instagram.com/shop/'},false)).status,401);
 for(const data of [{profileUrl:'https://evil.example/shop/'},{profileUrl:'https://instagram.com/reel/Source/'},{profileUrl:'https://instagram.com/shop/',requestId:'bad'},{profileUrl:'https://instagram.com/shop/',ownerEmail:'fake@example.com'},{profileUrl:'https://instagram.com/shop/',limit:100}])assert.equal((await f.bridge('prospects/prepare',data)).status,400);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM outreach_prospects').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM shops').get().n,0);
});
test('offline canonical-handle retries and racing preparation create one 30-post prospect without an invented seller email',async t=>{
 const f=await fixture(t),results=await Promise.all([f.prepare('Sample.Shop'),f.prepare('sample.shop',{requestId:randomUUID()})]),[one,two]=results;
 assert.equal(one.id,two.id);assert.equal(one.previewToken,two.previewToken);assert.match(one.previewToken,/^[a-f0-9]{64}$/);assert.equal(one.job.id,two.job.id);assert.equal(one.job.limit,30);assert.equal(one.job.status,'queued');assert.equal(one.status,'preparing');
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM shops').get().n,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM instagram_import_jobs').get().n,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM seller_bootstraps').get().n,0);assert.match(f.db.prepare('SELECT owner_user_id FROM shops').get().owner_user_id,/^prospect:/);
 const list=await(await f.bridge('prospects/list')).json();assert.equal(list.prospects.length,1);assert.equal((await(await f.bridge('prospects/status',{prospectId:one.id})).json()).prospect.id,one.id);
 const empty=await(await f.preview(one.previewToken)).json();assert.equal(empty.mode,'preview');assert.deepEqual(empty.products,[]);assert.match(empty.shop.description,/being prepared/);assert.equal(empty.shop.whatsappNumber,'');assert.equal(empty.capabilities.tryOn.available,false);
});
test('bounded backlog waits offline, runs at most one claim and five starts daily, and never repeats failed analysis',async t=>{
 const f=await fixture(t),prospects=[];for(let i=0;i<6;i++){prospects.push(await f.prepare(`queue_${i}`));f.setTime(f.time+1000);}
 for(let i=0;i<5;i++){const claims=await Promise.all([f.claim(),f.claim()]);assert.equal(claims.filter(Boolean).length,1);const job=claims.find(Boolean);await f.bridge(`jobs/${job.id}/fail`,{claimToken:job.claimToken,error:'analysis-failed'});}
 assert.equal(await f.claim(),null);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM instagram_import_jobs WHERE status='queued'").get().n,1);
 const failed=prospects.find(p=>f.db.prepare('SELECT status FROM instagram_import_jobs WHERE id=?').get(p.job.id).status==='failed'),again=await f.prepare(failed.profileHandle);assert.equal(again.job.id,failed.job.id);assert.equal(again.status,'failed');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM instagram_import_jobs').get().n,6);
 f.setTime(f.time+86400001);const next=await f.claim();assert.ok(next);assert.equal(next.limit,30);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM instagram_import_jobs WHERE status='failed'").get().n,5);
});
test('public samples expose only completed import snapshots and scoped media, retaining ordinary draft privacy',async t=>{
 const f=await fixture(t),one=await f.prepare('one_shop'),job=await f.claim(),media=await f.upload(job),result=plan();await f.complete(job,result,media);
 const ready=await f.preview(one.previewToken);assert.equal(ready.status,200);const data=await ready.json();assert.equal(data.products.length,1);const product=data.products[0];assert.equal(product.title,'Observed outfit 0');for(const field of ['price','sizes','fabric','work','availability'])assert.equal(product[field],'');assert.equal(data.shop.whatsappNumber,'');assert.equal(data.capabilities.tryOn.available,false);assert.equal(product.photos[0].url,`/api/storefront/v1/previews/${one.previewToken}/media/${media.id}`);
 const ordinary=await handlePlatformRequest(new Request(`${base}/api/platform/media/${media.id}`),f.env);assert.equal(ordinary.status,404);
 const body=await f.preview(one.previewToken,media.id);assert.equal(body.status,200);assert.deepEqual(Buffer.from(await body.arrayBuffer()),png);assert.equal(body.headers.get('referrer-policy'),'no-referrer');
 const partial=await f.preview(one.previewToken,media.id,{headers:{range:'bytes=0-0'}});assert.equal(partial.status,206);assert.equal((await partial.arrayBuffer()).byteLength,1);
 const head=await f.preview(one.previewToken,media.id,{method:'HEAD'});assert.equal(head.status,200);assert.equal((await head.arrayBuffer()).byteLength,0);assert.equal((await f.preview(one.previewToken,media.id,{headers:{range:'bytes=999999-'}})).status,416);
 const text=JSON.stringify(data);for(const value of ['owner_user_id','object_key','placeholder_owner_id','claim_token','source_id'])assert.equal(text.includes(value),false);
 assert.equal((await f.preview(one.previewToken,'',{method:'POST'})).status,405);assert.equal((await f.preview('a'.repeat(64))).status,404);
 const other=await f.prepare('other_shop');assert.equal((await f.preview(other.previewToken,media.id)).status,404);
});
test('later private title, source and gallery edits cannot change an immutable outreach snapshot',async t=>{
 const f=await fixture(t),one=await f.prepare(),job=await f.claim(),media=await f.upload(job);await f.complete(job,plan(),media);
 const original=await(await f.preview(one.previewToken)).json(),product=original.products[0],shop=f.db.prepare('SELECT shop_id FROM outreach_prospects WHERE id=?').get(one.id).shop_id,newMedia=randomUUID();
 f.db.prepare("INSERT INTO media(id,shop_id,object_key,mime_type,byte_size,kind,created_at) VALUES(?,?,?,'image/png',?,'photo','2026-11-20')").run(newMedia,shop,'private-new-photo',png.length);f.objects.set('private-new-photo',png);
 f.db.prepare('UPDATE products SET title=?,description=?,reel_url=?,photo_media_id=?,photo_media_ids_json=?,reels_json=?,version=version+1 WHERE id=?').run('PRIVATE DRAFT TITLE','PRIVATE NOTES','https://www.instagram.com/reel/PrivateNew/',newMedia,JSON.stringify([newMedia]),JSON.stringify([{url:'https://www.instagram.com/reel/PrivateNew/'}]),product.id);
 f.db.prepare("INSERT INTO products(id,shop_id,title,created_at,updated_at) VALUES(?,?,?,'2026-11-20','2026-11-20')").run(randomUUID(),shop,'UNRELATED PRIVATE PRODUCT');
 assert.deepEqual(await(await f.preview(one.previewToken)).json(),original);assert.equal((await f.preview(one.previewToken,newMedia)).status,404);assert.equal((await f.preview(one.previewToken,media.id)).status,200);
});
test('partial completion stays empty and handover or revocation immediately withdraws sample and media',async t=>{
 const f=await fixture(t),one=await f.prepare(),job=await f.claim(),media=await f.upload(job),result=plan(3),payload={claimToken:job.claimToken,plan:result,assets:[{requestId:result.requests[0].requestId,photoMediaId:media.id}]};
 const partial=await f.bridge(`jobs/${job.id}/complete`,payload);assert.equal((await partial.json()).pending,true);assert.deepEqual((await(await f.preview(one.previewToken)).json()).products,[]);assert.equal((await f.preview(one.previewToken,media.id)).status,404);
 await f.bridge(`jobs/${job.id}/complete`,payload);assert.equal((await(await f.preview(one.previewToken)).json()).products.length,3);
 f.db.prepare('UPDATE outreach_prospects SET revoked_at=? WHERE id=?').run(f.time,one.id);assert.equal((await f.preview(one.previewToken)).status,404);assert.equal((await f.preview(one.previewToken,media.id)).status,404);
 f.db.prepare('UPDATE outreach_prospects SET revoked_at=NULL WHERE id=?').run(one.id);f.db.prepare("UPDATE shops SET owner_user_id='real-seller' WHERE id=(SELECT shop_id FROM outreach_prospects WHERE id=?)").run(one.id);assert.equal((await f.preview(one.previewToken)).status,404);assert.equal((await f.preview(one.previewToken,media.id)).status,404);
});
