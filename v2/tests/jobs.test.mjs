import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,secret} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {png,mp4} from './media-fixtures.mjs';
import {sha256} from '../server/core.mjs';
import {putAsset} from '../server/media.mjs';

async function setup(t){
 const f=await fixture(t);f.setTime(Date.now());const registered=await f.signup(),cookie=f.cookies(registered),data=await registered.json();
 const api=(path,options={})=>handleV2(f.request(path,options),f.env);
 const seller=(path,options={})=>api(`shops/${data.shop.id}/${path}`,{cookie,...options});
 const operator=(path,body={},authorized=true)=>api('operator/'+path,{method:'POST',data:body,headers:authorized?{authorization:'Bearer '+secret}:{}});
 const create=async(extra={})=>{const response=await seller('imports',{method:'POST',data:{profileUrl:'https://www.instagram.com/sample_boutique/',limit:30,requestId:randomUUID(),...extra}});assert.equal(response.status,201,await response.clone().text());return(await response.json()).job;};
 const claim=async(kinds=['instagram_import'])=>{const response=await operator('jobs/claim',{kinds});assert.equal(response.status,200,await response.clone().text());return(await response.json()).job;};
 const source=async(job,externalId='SourceOne12',extra={})=>{const response=await operator(`jobs/${job.id}/source`,{leaseToken:job.leaseToken,externalId,url:`https://www.instagram.com/reel/${externalId}/`,caption:'Original source caption',metadata:{sourceVerification:'post-permalink-article'},assetIds:[],...extra});assert.equal(response.status,200,await response.clone().text());return(await response.json()).source;};
 const upload=async(job,sourceId,{bytes=png(),provenance='instagram_original',quality={},parentAssetId,frameTimestampMs}={})=>{const form=new FormData();form.set('leaseToken',job.leaseToken);form.set('sourceId',sourceId);form.set('provenance',provenance);form.set('quality',JSON.stringify(quality));if(parentAssetId)form.set('parentAssetId',parentAssetId);if(frameTimestampMs!==undefined)form.set('frameTimestampMs',String(frameTimestampMs));form.set('file',new Blob([bytes]),'source.asset');return api(`operator/jobs/${job.id}/assets`,{method:'POST',body:form,headers:{authorization:'Bearer '+secret}});};
 const videoProof=async(bytes=mp4())=>({verified:true,verification:'ffprobe-frames-v1',sha256:await sha256(bytes),width:360,height:640,durationMs:2000,frameCount:60});
 return{...f,...data,cookie,api,seller,operator,create,claim,source,upload,videoProof};
}

test('imports are request-idempotent, profile scoped and private bearer claims never expose token hashes',async t=>{
 const f=await setup(t),requestId=randomUUID(),job=await f.create({requestId});
 const repeated=await f.seller('imports',{method:'POST',data:{profileUrl:'https://www.instagram.com/sample_boutique/',limit:30,requestId}});assert.equal(repeated.status,200);assert.equal((await repeated.json()).job.id,job.id);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n,1);
 assert.equal((await f.seller('imports',{method:'POST',data:{profileUrl:'https://www.instagram.com/different/',limit:30,requestId}})).status,409);
 assert.equal((await f.seller('imports',{method:'POST',data:{profileUrl:'https://www.instagram.com/different/',limit:30,requestId:randomUUID()}})).status,409);
 assert.equal((await f.operator('jobs/claim',{},false)).status,401);
 const claimed=await f.claim();assert.equal(claimed.id,job.id);assert.match(claimed.leaseToken,/^[a-f0-9]{64}$/);assert.equal(Object.hasOwn(claimed,'lease_token_hash'),false);assert.notEqual(f.db.prepare('SELECT lease_token_hash FROM v2_jobs').get().lease_token_hash,claimed.leaseToken);
 assert.equal(await f.claim(),null);const rows=(await(await f.seller('imports')).json()).jobs;assert.equal(Object.hasOwn(rows[0],'leaseToken'),false);
});
test('the app returns bounded JSON errors for wrong tenants and malformed source links',async t=>{
 const f=await setup(t),job=await f.create(),claimed=await f.claim();
 const other=await f.signup('different@example.test'),otherCookie=f.cookies(other);
 for(const path of ['imports','sources','insights']){const response=await f.seller(path,{cookie:otherCookie});assert.equal(response.status,404);assert.equal((await response.json()).error.code,'shop_not_found');}
 assert.equal((await f.seller(`imports/${job.id}`,{cookie:otherCookie})).status,404);
 for(const url of ['https://evil.example/reel/SourceOne12/','https://www.instagram.com/reel/Different12/','http://www.instagram.com/reel/SourceOne12/']){
  const response=await f.operator(`jobs/${job.id}/source`,{leaseToken:claimed.leaseToken,externalId:'SourceOne12',url,assetIds:[]});assert.equal(response.status,400);assert.equal((await response.json()).error.code,'invalid_source');
 }
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_sources').get().n,0);
});
test('raw unavailable sources survive a blocked import, and progress heartbeats cannot erase useful counts',async t=>{
 const f=await setup(t);await f.create();const job=await f.claim(),source=await f.source(job);
 let saved=await f.seller('sources');assert.equal(saved.status,200);assert.deepEqual((await saved.json()).summary,{captured:1,usable:0,photos:0,videos:0});assert.ok(source.url.includes('/SourceOne12/'));
 await f.operator(`jobs/${job.id}/progress`,{leaseToken:job.leaseToken,progress:{saved:1,usable:0,total:30}});await f.operator(`jobs/${job.id}/progress`,{leaseToken:job.leaseToken,progress:{message:'Still working'}});await f.operator(`jobs/${job.id}/progress`,{leaseToken:job.leaseToken,progress:{saved:0,total:1}});
 const progress=JSON.parse(f.db.prepare('SELECT progress_json FROM v2_jobs').get().progress_json);assert.equal(progress.saved,1);assert.equal(progress.total,30);
 const stopped=await f.operator(`jobs/${job.id}/fail`,{leaseToken:job.leaseToken,code:'login_required'});assert.equal(stopped.status,200);assert.equal((await stopped.json()).job.status,'blocked');
 assert.equal((await(await f.seller('sources')).json()).summary.captured,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
 const retry=await f.seller(`imports/${job.id}/retry`,{method:'POST',data:{}});assert.equal(retry.status,200);assert.equal((await retry.json()).job.status,'queued');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_sources').get().n,1);
});
test('expired leases cannot be resurrected and reclaims invalidate the old token',async t=>{
 const f=await setup(t);await f.create();const first=await f.claim();f.db.prepare('UPDATE v2_jobs SET lease_expires_at=? WHERE id=?').run(Date.now()-1,first.id);
 for(const action of ['progress','source','complete','fail']){const data=action==='progress'?{progress:{saved:1}}:action==='source'?{externalId:'SourceOne12',url:'https://www.instagram.com/reel/SourceOne12/',assetIds:[]}:action==='complete'?{result:{saved:0,usable:0}}:{code:'network_error'};assert.equal((await f.operator(`jobs/${first.id}/${action}`,{leaseToken:first.leaseToken,...data})).status,409);}
 const second=await f.claim();assert.equal(second.id,first.id);assert.notEqual(second.leaseToken,first.leaseToken);
 assert.equal((await f.operator(`jobs/${first.id}/progress`,{leaseToken:first.leaseToken,progress:{saved:1}})).status,409);
 f.db.prepare('UPDATE v2_jobs SET attempts=3,lease_expires_at=? WHERE id=?').run(Date.now()-1,first.id);assert.equal(await f.claim(),null);assert.equal(f.db.prepare('SELECT status FROM v2_jobs').get().status,'failed');
});
test('cancelled leases fence source batches and asynchronous object writes',async t=>{
 const f=await setup(t);await f.create();const job=await f.claim(),source=await f.source(job),before=f.db.prepare('SELECT COUNT(*) n FROM v2_captures').get().n;
 const original=f.env.DB.batch;let once=false;f.env.DB.batch=async statements=>{if(!once&&statements.some(s=>s.sql.includes('INSERT INTO v2_job_stages'))){once=true;f.db.prepare("UPDATE v2_jobs SET status='cancelled',lease_token_hash=NULL WHERE id=?").run(job.id);}return original(statements);};
 const late=await f.operator(`jobs/${job.id}/source`,{leaseToken:job.leaseToken,externalId:'SourceOne12',url:source.url,caption:'A late changed caption',assetIds:[]});assert.equal(late.status,409);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_captures').get().n,before);f.env.DB.batch=original;
 await f.create();const second=await f.claim(),next=await f.source(second,'SourceTwo12'),put=f.bucket.put;
 f.bucket.put=async(...args)=>{await put(...args);f.db.prepare("UPDATE v2_jobs SET status='cancelled',lease_token_hash=NULL WHERE id=?").run(second.id);};
 const upload=await f.upload(second,next.id,{bytes:png({colour:111})});assert.equal(upload.status,409);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_source_assets WHERE source_id=?').get(next.id).n,0);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_assets WHERE validation_status='ready'").get().n,0);
});
test('source media must be tied to its exact source and job, not merely the same shop',async t=>{
 const f=await setup(t);await f.create();const job=await f.claim(),one=await f.source(job),two=await f.source(job,'SourceTwo12');
 const uploaded=await f.upload(job,one.id,{quality:{sourceUrl:one.url,sourceVerification:'post-permalink-article'}});assert.equal(uploaded.status,201,await uploaded.clone().text());const asset=(await uploaded.json()).asset;
 const attach=await f.operator(`jobs/${job.id}/source`,{leaseToken:job.leaseToken,externalId:'SourceTwo12',url:two.url,caption:'Different garment',assetIds:[asset.id]});assert.equal(attach.status,400);
 const wrongUrl=await f.upload(job,one.id,{bytes:png({colour:99}),quality:{sourceUrl:two.url}});assert.equal(wrongUrl.status,400);
 const badOrigin=await f.upload(job,one.id,{bytes:png({colour:98}),provenance:'browser_screenshot'});assert.equal(badOrigin.status,400);
 await f.seller(`imports/${job.id}/cancel`,{method:'POST',data:{}});await f.create();const next=await f.claim();assert.equal((await f.upload(next,one.id,{bytes:png({colour:97})})).status,400);
});
test('source videos require their actual byte hash and decoded proof before readiness, and frames retain the exact parent',async t=>{
 const f=await setup(t);await f.create();const job=await f.claim(),one=await f.source(job),two=await f.source(job,'SourceTwo12'),bytes=mp4(),proof=await f.videoProof(bytes);
 const falseHash=await f.upload(job,one.id,{bytes,quality:{...proof,sha256:'a'.repeat(64)}});assert.equal(falseHash.status,400);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_assets').get().n,0);
 const badVideo=await f.upload(job,one.id,{bytes:mp4({handler:'soun'}),quality:proof});assert.equal(badVideo.status,415);
 const uploaded=await f.upload(job,one.id,{bytes,quality:proof});assert.equal(uploaded.status,201,await uploaded.clone().text());const parent=(await uploaded.json()).asset;assert.equal(parent.validationStatus,'ready');const stored=f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(parent.id);assert.equal(JSON.parse(stored.quality_json).verifiedSha256,await sha256(bytes));assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs WHERE kind=?').get('media_validation').n,0);
 const cross=await f.upload(job,two.id,{bytes:png({colour:90}),provenance:'video_frame',parentAssetId:parent.id,frameTimestampMs:1000,quality:{parentSha256:proof.sha256}});assert.equal(cross.status,400);
 const frame=await f.upload(job,one.id,{bytes:png({colour:91}),provenance:'video_frame',parentAssetId:parent.id,frameTimestampMs:1000,quality:{parentSha256:proof.sha256,sourceUrl:one.url}});assert.equal(frame.status,201,await frame.clone().text());const child=(await frame.json()).asset;const row=f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(child.id);assert.equal(row.parent_asset_id,parent.id);assert.equal(row.frame_timestamp_ms,1000);assert.equal(row.source_post_id,one.id);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
});
test('manual uploaded video stays private and pending until an atomic leased validation completes',async t=>{
 const f=await setup(t),bytes=mp4(),asset=await putAsset(f.env,f.shop.id,{bytes});assert.equal(asset.validationStatus,'pending');assert.equal((await f.api('media/'+asset.id,{cookie:f.cookie})).status,404);
 const job=await f.claim(['media_validation']),proof={...await f.videoProof(bytes),assetId:asset.id};
 const download=await f.api(`operator/jobs/${job.id}/asset/${asset.id}`,{headers:{authorization:'Bearer '+secret,'x-worker-lease':job.leaseToken}});assert.equal(download.status,200);assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);
 assert.equal((await f.operator(`jobs/${job.id}/complete`,{leaseToken:job.leaseToken,result:{...proof,sha256:'b'.repeat(64)}})).status,400);assert.equal(f.db.prepare('SELECT validation_status FROM v2_assets WHERE id=?').get(asset.id).validation_status,'pending');
 const completed=await f.operator(`jobs/${job.id}/complete`,{leaseToken:job.leaseToken,result:proof});assert.equal(completed.status,200,await completed.clone().text());assert.equal((await completed.json()).job.status,'complete');assert.equal((await f.api('media/'+asset.id,{cookie:f.cookie})).status,200);assert.equal((await f.api('media/'+asset.id)).status,404);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
});
test('cancellation racing video completion cannot mark its asset ready',async t=>{
 const f=await setup(t),bytes=mp4(),asset=await putAsset(f.env,f.shop.id,{bytes}),job=await f.claim(['media_validation']),proof={...await f.videoProof(bytes),assetId:asset.id},original=f.env.DB.batch;let once=false;
 f.env.DB.batch=async statements=>{if(!once&&statements.some(s=>s.sql.includes("validation_status='ready'"))){once=true;f.db.prepare("UPDATE v2_jobs SET status='cancelled',lease_token_hash=NULL WHERE id=?").run(job.id);}return original(statements);};
 const response=await f.operator(`jobs/${job.id}/complete`,{leaseToken:job.leaseToken,result:proof});assert.equal(response.status,409);assert.equal(f.db.prepare('SELECT validation_status FROM v2_assets WHERE id=?').get(asset.id).validation_status,'pending');assert.equal(f.db.prepare('SELECT status FROM v2_jobs WHERE id=?').get(job.id).status,'cancelled');
});
test('creating a draft from a source is idempotent and re-imports preserve seller fields and publication privacy',async t=>{
 const f=await setup(t);await f.create();const job=await f.claim(),source=await f.source(job),uploaded=await f.upload(job,source.id),asset=(await uploaded.json()).asset;
 await f.source(job,'SourceOne12',{assetIds:[asset.id]});const created=await f.seller(`sources/${source.id}/product`,{method:'POST',data:{title:'Imported dress'}});assert.equal(created.status,200,await created.clone().text());const product=(await created.json()).product;assert.equal(product.status,'draft');assert.equal(product.coverAssetId,asset.id);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
 const edit=await f.seller('products/'+product.id,{method:'PATCH',data:{expectedVersion:product.version,title:'Seller chosen title',description:'Seller confirmed description',priceOnRequest:false,priceMinor:750000,sizes:['M']}});assert.equal(edit.status,200,await edit.clone().text());const edited=(await edit.json()).product;
 await f.source(job,'SourceOne12',{caption:'A refreshed source caption',assetIds:[asset.id]});const repeat=await f.seller(`sources/${source.id}/product`,{method:'POST',data:{title:'AI replacement'}});assert.equal(repeat.status,200);const current=(await repeat.json()).product;assert.equal(current.id,edited.id);assert.equal(current.version,edited.version);assert.equal(current.title,'Seller chosen title');assert.equal(current.priceMinor,750000);assert.deepEqual(current.sizes,['M']);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,1);
 assert.equal((await f.api('media/'+asset.id)).status,404);assert.equal((await f.api('storefront/'+f.shop.slug)).status,404);
});
test('anonymous metrics are publication/product scoped, deduplicated and exclude the owner',async t=>{
 const f=await setup(t),asset=await putAsset(f.env,f.shop.id,{bytes:png()});
 const created=await f.seller('products',{method:'POST',data:{title:'A published piece',status:'active',media:[{assetId:asset.id}],coverAssetId:asset.id}});assert.equal(created.status,201,await created.clone().text());const product=(await created.json()).product;
 const shop=(await(await f.seller('')).json()).shop;const update=await f.api('shops/'+f.shop.id,{method:'PATCH',cookie:f.cookie,data:{expectedVersion:shop.draftVersion,whatsappNumber:'15555550123'}});assert.equal(update.status,200);const current=(await update.json()).shop;
 const publish=await f.seller('publish',{method:'POST',data:{expectedVersion:current.draftVersion}});assert.equal(publish.status,200,await publish.clone().text());
 const path='storefront/'+f.shop.slug+'/events';const owner=await f.api(path,{method:'POST',cookie:f.cookie,data:{type:'page_view'}});assert.deepEqual(await owner.json(),{recorded:false});assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_metric_events').get().n,0);
 const first=await f.api(path,{method:'POST',data:{type:'page_view'}});assert.deepEqual(await first.clone().json(),{recorded:true});const visitor=f.cookies(first);const repeat=await f.api(path,{method:'POST',cookie:visitor,data:{type:'page_view'}});assert.deepEqual(await repeat.json(),{recorded:false});
 assert.equal((await f.api(path,{method:'POST',cookie:visitor,data:{type:'product_view'}})).status,400);assert.equal((await f.api(path,{method:'POST',cookie:visitor,data:{type:'product_view',productId:randomUUID()}})).status,400);
 assert.equal((await f.api(path,{method:'POST',cookie:visitor,data:{type:'product_view',productId:product.id}})).status,200);assert.equal((await f.api(path,{method:'POST',cookie:visitor,data:{type:'sale',productId:product.id}})).status,400);
 const stats=await(await f.seller('insights')).json();assert.equal(stats.summary.visits,1);assert.equal(stats.summary.productOpens,1);assert.equal(stats.summary.whatsappTaps,0);assert.equal(Object.hasOwn(stats.summary,'sales'),false);assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM v2_metric_events').all()),new RegExp(visitor.split('=')[1]));
});
test('completed import counts come from saved source records, not an optimistic worker report',async t=>{
 const f=await setup(t);await f.create();const job=await f.claim();await f.source(job);const source=await f.source(job,'SourceTwo12');const uploaded=await f.upload(job,source.id,{bytes:png({colour:103})});const asset=(await uploaded.json()).asset;await f.source(job,'SourceTwo12',{assetIds:[asset.id]});
 const response=await f.operator(`jobs/${job.id}/complete`,{leaseToken:job.leaseToken,result:{saved:30,usable:30}});assert.equal(response.status,200,await response.clone().text());assert.deepEqual((await response.json()).job.progress,{saved:2,usable:1});
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
});
test('an exact-byte original already uploaded manually can be attached through a verified source without losing provenance evidence',async t=>{
 const f=await setup(t),bytes=png({colour:106}),manual=await putAsset(f.env,f.shop.id,{bytes});await f.create();const job=await f.claim(),source=await f.source(job);
 const premature=await f.operator(`jobs/${job.id}/source`,{leaseToken:job.leaseToken,externalId:'SourceOne12',url:source.url,assetIds:[manual.id]});assert.equal(premature.status,400,'manual assets cannot be attached without exact-source evidence');
 const uploaded=await f.upload(job,source.id,{bytes,quality:{sourceUrl:source.url,sourceVerification:'post-permalink-article'}});assert.equal(uploaded.status,201,await uploaded.clone().text());assert.equal((await uploaded.json()).asset.id,manual.id);
 await f.source(job,'SourceOne12',{assetIds:[manual.id]});const evidence=f.db.prepare("SELECT output_json FROM v2_job_stages WHERE job_id=? AND source_id=? AND stage='asset_attestation'").get(job.id,source.id);assert.ok(evidence);const quality=JSON.parse(evidence.output_json);assert.equal(quality.provenance,'instagram_original');assert.equal(quality.sha256,await sha256(bytes));assert.equal(quality.quality.sourceUrl,source.url);assert.equal(f.db.prepare('SELECT provenance FROM v2_assets WHERE id=?').get(manual.id).provenance,'seller_upload');
});

test('Instagram claim starts have a rolling global daily limit while video validation remains available',async t=>{
 const f=await setup(t);
 for(let index=0;index<5;index++){
  await f.create();const job=await f.claim();assert.ok(job);
  const done=await f.operator(`jobs/${job.id}/complete`,{leaseToken:job.leaseToken,result:{saved:0,usable:0}});assert.equal(done.status,200);
 }
 assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_events WHERE type='instagram_started'").get().n,5);
 const waiting=await f.create();assert.equal(await f.claim(),null);assert.equal(await f.claim(),null);
 assert.equal(f.db.prepare('SELECT status,attempts FROM v2_jobs WHERE id=?').get(waiting.id).status,'queued');assert.equal(f.db.prepare('SELECT attempts FROM v2_jobs WHERE id=?').get(waiting.id).attempts,0);
 assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_events WHERE type='instagram_started'").get().n,5);
 const bytes=mp4(),asset=await putAsset(f.env,f.shop.id,{bytes}),validation=await f.claim(['instagram_import','media_validation']);assert.equal(validation.kind,'media_validation');
 assert.equal((await f.operator(`jobs/${validation.id}/complete`,{leaseToken:validation.leaseToken,result:{...await f.videoProof(bytes),assetId:asset.id}})).status,200);
 assert.equal(await f.claim(),null);
 f.db.prepare("UPDATE v2_events SET created_at=? WHERE type='instagram_started'").run(new Date(Date.now()-86400000-1000).toISOString());
 const resumed=await f.claim();assert.equal(resumed.id,waiting.id);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_events WHERE type='instagram_started'").get().n,6);
});

test('only one Instagram import can hold a global lease and racing claims record one actual start',async t=>{
 const f=await setup(t);await f.create();const competing=await Promise.all([f.claim(),f.claim()]);assert.equal(competing.filter(Boolean).length,1);const active=competing.find(Boolean);
 const response=await f.api('shops',{method:'POST',cookie:f.cookie,data:{name:'Second shop',slug:'second-shop'}});assert.equal(response.status,201,await response.clone().text());const other=(await response.json()).shop;
 const queued=await f.api(`shops/${other.id}/imports`,{method:'POST',cookie:f.cookie,data:{profileUrl:'https://www.instagram.com/another_shop/',limit:30,requestId:randomUUID()}});assert.equal(queued.status,201);const waiting=(await queued.json()).job;
 assert.equal(await f.claim(),null);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_events WHERE type='instagram_started'").get().n,1);
 const asset=await putAsset(f.env,f.shop.id,{bytes:mp4()}),validation=await f.claim(['media_validation','instagram_import']);assert.equal(validation.kind,'media_validation');assert.ok(asset.id);
 assert.equal((await f.operator(`jobs/${active.id}/complete`,{leaseToken:active.leaseToken,result:{saved:0,usable:0}})).status,200);
 const next=await f.claim();assert.equal(next.id,waiting.id);assert.equal(next.shopId,other.id);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_events WHERE type='instagram_started'").get().n,2);
});

test('claim audit cleanup is bounded and leaves unrelated events intact',async t=>{
 const f=await setup(t),past=new Date(Date.now()-8*86400000).toISOString(),insert=f.db.prepare('INSERT INTO v2_events(id,shop_id,type,payload_json,created_at) VALUES(?,?,?,?,?)');
 for(let index=0;index<105;index++)insert.run(randomUUID(),f.shop.id,'instagram_started','{}',past);
 insert.run(randomUUID(),f.shop.id,'publication_created','{}',past);await f.create();assert.ok(await f.claim());
 assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_events WHERE type='instagram_started'").get().n,6);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_events WHERE type='publication_created'").get().n,1);
});

test('a failed import reports actually saved source media even if its progress acknowledgement was lost',async t=>{
 const f=await setup(t);await f.create();const job=await f.claim();await f.source(job);const source=await f.source(job,'SourceTwo12');
 const upload=await f.upload(job,source.id,{bytes:png({colour:119})});assert.equal(upload.status,201);const asset=(await upload.json()).asset;await f.source(job,'SourceTwo12',{assetIds:[asset.id]});
 assert.deepEqual(JSON.parse(f.db.prepare('SELECT progress_json FROM v2_jobs WHERE id=?').get(job.id).progress_json),{});
 const stopped=await f.operator(`jobs/${job.id}/fail`,{leaseToken:job.leaseToken,code:'network_error'});assert.equal(stopped.status,200);const result=(await stopped.json()).job;assert.equal(result.status,'partial');assert.deepEqual(result.progress,{saved:2,usable:1});
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_captures WHERE job_id=?').get(job.id).n,3);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,0);
 await f.seller(`imports/${job.id}/retry`,{method:'POST',data:{}});const retry=await f.claim();await f.operator(`jobs/${retry.id}/progress`,{leaseToken:retry.leaseToken,progress:{saved:99,usable:99,total:100}});
 const blocked=await f.operator(`jobs/${retry.id}/fail`,{leaseToken:retry.leaseToken,code:'login_required'});assert.equal(blocked.status,200);const report=(await blocked.json()).job;assert.equal(report.status,'blocked');assert.equal(report.progress.saved,2);assert.equal(report.progress.usable,1);assert.equal(report.progress.total,100);
});

test('Instagram import routes cannot list or stop an uploaded video validation job',async t=>{
 const f=await setup(t),asset=await putAsset(f.env,f.shop.id,{bytes:mp4()}),video=f.db.prepare("SELECT * FROM v2_jobs WHERE kind='media_validation'").get(),instagram=await f.create();
 const list=await(await f.seller('imports')).json();assert.deepEqual(list.jobs.map(job=>job.id),[instagram.id]);
 for(const [suffix,options]of [['',{}],['/cancel',{method:'POST',data:{}}],['/retry',{method:'POST',data:{}}]]){
  const response=await f.seller('imports/'+video.id+suffix,options);assert.equal(response.status,404);assert.equal((await response.json()).error.code,'job_not_found');
 }
 assert.equal(f.db.prepare('SELECT status FROM v2_jobs WHERE id=?').get(video.id).status,'queued');assert.equal(f.db.prepare('SELECT validation_status FROM v2_assets WHERE id=?').get(asset.id).validation_status,'pending');
 assert.equal((await f.claim(['media_validation'])).id,video.id);
});

test('explicit same-byte upload recovers a legacy cancelled video without reviving its old lease',async t=>{
 const f=await setup(t),bytes=mp4();
 const upload=async()=>{const form=new FormData();form.set('file',new Blob([bytes],{type:'video/mp4'}),'original.mp4');form.set('origin','seller_upload');const response=await f.seller('assets',{method:'POST',body:form});assert.equal(response.status,201,await response.clone().text());return(await response.json()).asset;};
 const asset=await upload(),before=f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(asset.id),old=await f.claim(['media_validation']),proof={...await f.videoProof(bytes),assetId:asset.id};
 f.db.prepare("UPDATE v2_jobs SET status='cancelled',lease_token_hash=NULL,lease_expires_at=NULL WHERE id=?").run(old.id);
 const attempts=await Promise.all([upload(),upload()]);assert.ok(attempts.every(next=>next.id===asset.id&&next.validationStatus==='pending'));assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n,1);assert.equal(f.objects.size,1);
 assert.equal((await f.operator(`jobs/${old.id}/complete`,{leaseToken:old.leaseToken,result:proof})).status,409);
 const next=await f.claim(['media_validation']);assert.equal(next.id,old.id);assert.notEqual(next.leaseToken,old.leaseToken);assert.equal((await f.operator(`jobs/${old.id}/complete`,{leaseToken:old.leaseToken,result:proof})).status,409);
 const duplicate=await upload();assert.equal(duplicate.id,asset.id);assert.equal(f.db.prepare('SELECT lease_token_hash FROM v2_jobs WHERE id=?').get(next.id).lease_token_hash,await sha256(next.leaseToken));assert.equal(f.db.prepare('SELECT attempts FROM v2_jobs WHERE id=?').get(next.id).attempts,1);
 assert.equal((await f.operator(`jobs/${next.id}/complete`,{leaseToken:next.leaseToken,result:proof})).status,200);assert.equal((await upload()).validationStatus,'ready');assert.equal(f.db.prepare('SELECT status FROM v2_jobs WHERE id=?').get(next.id).status,'complete');
 const after=f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(asset.id);assert.equal(after.sha256,before.sha256);assert.equal(after.object_key,before.object_key);assert.equal(after.provenance,'seller_upload');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n,1);
});

test('failed video processing stays rejected until an explicit original reupload and keeps tenant boundaries',async t=>{
 const f=await setup(t),bytes=mp4(),asset=await putAsset(f.env,f.shop.id,{bytes}),job=await f.claim(['media_validation']);
 assert.equal((await f.operator(`jobs/${job.id}/fail`,{leaseToken:job.leaseToken,code:'network_error'})).status,200);assert.equal((await(await f.seller('assets')).json()).assets[0].validationStatus,'rejected');assert.equal(f.db.prepare('SELECT status FROM v2_jobs WHERE id=?').get(job.id).status,'failed');
 const sourceAttempt=await putAsset(f.env,f.shop.id,{bytes,provenance:'instagram_original'});assert.equal(sourceAttempt.validationStatus,'rejected');assert.equal(f.db.prepare('SELECT status FROM v2_jobs WHERE id=?').get(job.id).status,'failed');
 const other=await f.signup('other-upload@example.test'),otherCookie=f.cookies(other),form=new FormData();form.set('file',new Blob([bytes]),'original.mp4');form.set('origin','seller_upload');assert.equal((await f.seller('assets',{cookie:otherCookie,method:'POST',body:form})).status,404);
 assert.equal(f.db.prepare('SELECT status FROM v2_jobs WHERE id=?').get(job.id).status,'failed');
 assert.equal((await putAsset(f.env,f.shop.id,{bytes})).validationStatus,'pending');const reset=f.db.prepare('SELECT * FROM v2_jobs WHERE id=?').get(job.id);assert.equal(reset.status,'queued');assert.equal(reset.error_code,null);assert.equal(reset.lease_token_hash,null);assert.equal(reset.attempts,0);
 const quality=JSON.parse(f.db.prepare('SELECT quality_json FROM v2_assets WHERE id=?').get(asset.id).quality_json);assert.equal(quality.rejected,undefined);assert.ok(quality.checks.includes('video_track'));assert.equal((await f.api('media/'+asset.id,{cookie:f.cookie})).status,404);
});

test('resuming an Instagram import never creates a second queued or leased import for its shop',async t=>{
 const f=await setup(t);await f.create();const paused=await f.claim();await f.operator(`jobs/${paused.id}/progress`,{leaseToken:paused.leaseToken,progress:{saved:2,total:30}});await f.operator(`jobs/${paused.id}/fail`,{leaseToken:paused.leaseToken,code:'login_required'});
 const active=await f.create();for(const state of ['queued','leased']){if(state==='leased')assert.equal((await f.claim()).id,active.id);const response=await f.seller(`imports/${paused.id}/retry`,{method:'POST',data:{}});assert.equal(response.status,409);assert.equal((await response.json()).error.code,'import_conflict');assert.equal(f.db.prepare('SELECT status FROM v2_jobs WHERE id=?').get(paused.id).status,'blocked');}
 await f.seller(`imports/${active.id}/cancel`,{method:'POST',data:{}});const resumed=await f.seller(`imports/${paused.id}/retry`,{method:'POST',data:{}});assert.equal(resumed.status,200);assert.equal((await resumed.json()).job.progress.total,30);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_jobs WHERE kind='instagram_import' AND status IN ('queued','leased')").get().n,1);
 assert.equal((await f.seller(`imports/${paused.id}/retry`,{method:'POST',data:{}})).status,409);
});

test('simultaneous resume requests for two stopped imports queue exactly one',async t=>{
 const f=await setup(t),one=await f.create();f.db.prepare("UPDATE v2_jobs SET status='failed' WHERE id=?").run(one.id);const two=await f.create();f.db.prepare("UPDATE v2_jobs SET status='blocked' WHERE id=?").run(two.id);
 const responses=await Promise.all([one,two].map(job=>f.seller(`imports/${job.id}/retry`,{method:'POST',data:{}})));assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_jobs WHERE kind='instagram_import' AND status='queued'").get().n,1);
});

test('import reads remain available to viewers while all three seller commands require edit permission',async t=>{
 const f=await setup(t);
 const setRole=role=>f.db.prepare('UPDATE v2_memberships SET role=? WHERE shop_id=? AND account_id=?').run(role,f.shop.id,f.user.id);
 setRole('editor');
 const requestId=randomUUID(),queued=await f.create({requestId});
 await f.claim();
 setRole('viewer');
 const state=()=>f.db.prepare('SELECT * FROM v2_jobs WHERE shop_id=? ORDER BY id').all(f.shop.id);
 const before=state();
 assert.equal((await f.seller('imports')).status,200);
 assert.equal((await f.seller('imports/'+queued.id)).status,200);
 assert.equal((await f.seller('sources')).status,200);
 for(const [tail,data] of [
  ['imports',{profileUrl:'https://www.instagram.com/sample_boutique/',limit:30,requestId}],
  ['imports/'+queued.id+'/cancel',{}],['imports/'+queued.id+'/retry',{}],
 ]){
  const response=await f.seller(tail,{method:'POST',data});
  assert.equal(response.status,403);
  assert.equal((await response.json()).error.code,'shop_edit_forbidden');
 }
 assert.deepEqual(state(),before);
 setRole('editor');
 assert.equal((await(await f.seller('imports/'+queued.id+'/cancel',{method:'POST',data:{}})).json()).job.status,'cancelled');
 f.db.prepare("UPDATE v2_jobs SET status='partial' WHERE id=?").run(queued.id);
 assert.equal((await(await f.seller('imports/'+queued.id+'/retry',{method:'POST',data:{}})).json()).job.status,'queued');
 assert.equal(state().length,1);
});

test('seller import commands respect a role change at the database write',async t=>{
 for(const action of ['create','cancel','retry']){
  const f=await setup(t);
  const job=action==='create'?null:await f.create();
  if(action==='retry')f.db.prepare("UPDATE v2_jobs SET status='failed' WHERE id=?").run(job.id);
  const state=()=>f.db.prepare('SELECT * FROM v2_jobs WHERE shop_id=?').all(f.shop.id);
  const before=state(),prepare=f.env.DB.prepare.bind(f.env.DB);
  let switched=false;
  f.env.DB.prepare=sql=>{
   const statement=prepare(sql);
   if(!switched&&/^(INSERT INTO|UPDATE) v2_jobs/.test(sql)){
    const run=statement.run.bind(statement);
    statement.run=async()=>{
     if(action==='cancel')f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id,f.user.id);
     else f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id,f.user.id);
     switched=true;
     return run();
    };
   }
   return statement;
  };
  const tail=job?'imports/'+job.id+'/'+action:'imports';
  const data=job?{}:{profileUrl:'https://www.instagram.com/sample_boutique/',requestId:randomUUID()};
  const response=await f.seller(tail,{method:'POST',data});
  assert.equal(switched,true,action);
  assert.equal(response.status,action==='cancel'?404:403,action);
  assert.deepEqual(state(),before);
 }
});
