import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {handleInstagramImportRequest} from '../platform/backend/instagram-jobs.mjs';
import {handleProspectPreview} from '../platform/backend/outreach-prospects.mjs';
import {handlePlatformRequest} from '../platform/backend/service.mjs';
import {listStoredInstagramSources} from '../platform/backend/instagram-captures.mjs';
const base='https://catalog.example',secret='q'.repeat(64),png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP8z0AaYCJR/aiGUQ1DwwAAQWMBH6pE20QAAAAASUVORK5CYII=','base64');
const box=(type,payload)=>{const size=Buffer.alloc(4);size.writeUInt32BE(payload.length+8);return Buffer.concat([size,Buffer.from(type),payload]);},handler=Buffer.alloc(12);handler.write('vide',8);
const video=Buffer.concat([box('ftyp',Buffer.from('isom\0\0\0\0mp42','binary')),box('moov',Buffer.concat([box('mvhd',Buffer.alloc(20)),box('trak',box('mdia',box('hdlr',handler)))])),box('mdat',Buffer.alloc(4096))]);
async function fixture(t){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');t.after(()=>db.close());
 const dir=new URL('../platform/hosted/drizzle/',import.meta.url);for(const name of(await readdir(dir)).filter(name=>name.endsWith('.sql')).sort())db.exec(await readFile(new URL(name,dir),'utf8'));
 let beforeRepair;
 const objects=new Map(),DB={prepare(sql){let args=[];const s={bind(...values){args=values;return s;},async first(){return db.prepare(sql).get(...args)||null;},async all(){return{results:db.prepare(sql).all(...args)};},async run(){return s.sync();},sync(){if(beforeRepair&&sql.startsWith('UPDATE instagram_captured_posts SET photo_media_ids_json=')){const hook=beforeRepair;beforeRepair=null;hook();}return{meta:{changes:db.prepare(sql).run(...args).changes}};}};return s;},async batch(statements){db.exec('BEGIN IMMEDIATE');try{const r=statements.map(s=>s.sync());db.exec('COMMIT');return r;}catch(error){db.exec('ROLLBACK');throw error;}}};
 const env={DB,TRYON_BRIDGE_SECRET:secret,BUCKET:{async put(key,bytes){objects.set(key,new Uint8Array(bytes));},async get(key){return objects.has(key)?{body:objects.get(key)}:null;}}};
 const bridge=(p,data={},auth=true)=>handleInstagramImportRequest(new Request(`${base}/api/platform/instagram-imports/bridge/${p}`,{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:`Bearer ${secret}`}:{})},body:JSON.stringify(data)}),env);
 const prepare=async(handle='capture_shop')=>{const r=await bridge('prospects/prepare',{profileUrl:`https://www.instagram.com/${handle}/`});assert.ok(r.ok,await r.clone().text());return(await r.json()).prospect;};
 const claim=async()=>{const r=await bridge('claim');assert.ok(r.ok);return(await r.json()).job;};
 const upload=async(job,purpose,photoOrigin='instagram-decoded-video-frame',{bytes=png,mime='image/png'}={})=>{const form=new FormData();form.set('claimToken',job.claimToken);form.set('assetKey',randomUUID());if(purpose)form.set('purpose',purpose);if(photoOrigin!==null)form.set('photoOrigin',photoOrigin);form.set('file',new Blob([bytes],{type:mime}),'capture.asset');return handleInstagramImportRequest(new Request(`${base}/api/platform/instagram-imports/bridge/jobs/${job.id}/assets`,{method:'POST',headers:{authorization:`Bearer ${secret}`},body:form}),env);};
 const source=(media,extra={})=>({sourcePostId:'ig-CaptureOne',url:'https://www.instagram.com/reel/CaptureOne/',position:0,caption:'Original caption <img src=x>',photoMediaIds:[media.id],videoMediaId:null,...extra});
 const save=(job,sources,auth=true)=>bridge(`jobs/${job.id}/sources`,{claimToken:job.claimToken,sources},auth);
 const preview=(token,media='')=>handleProspectPreview(new Request(`${base}/api/storefront/v1/previews/${token}${media?'/media/'+media:''}`),env);
 const repair=(job,input,auth=true)=>bridge(`jobs/${job.id}/sources/repair`,{claimToken:job.claimToken,...input},auth);
 return{db,env,bridge,prepare,claim,upload,source,save,preview,repair,beforeRepair:hook=>{beforeRepair=hook;}};
}
test('captured sources reach the database and original-post preview before grouping',async t=>{
 const f=await fixture(t),p=await f.prepare(),job=await f.claim(),r=await f.upload(job,'source-capture');assert.equal(r.status,200);const media=(await r.json()).media;
 const saved=await f.save(job,[f.source(media)]);assert.equal(saved.status,200,await saved.clone().text());assert.equal((await saved.json()).totalCaptured,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM products').get().n,0);
 const data=await(await f.preview(p.previewToken)).json();assert.equal(data.products.length,1);assert.equal(data.products[0].design.category,'Instagram source');assert.equal(data.products[0].price,'');assert.equal(data.shop.whatsappNumber,'');assert.equal(data.capabilities.tryOn.available,false);
 assert.equal((await f.preview(p.previewToken,media.id)).status,200);assert.equal((await handlePlatformRequest(new Request(`${base}/api/platform/media/${media.id}`),f.env)).status,404);
 const shop=f.db.prepare('SELECT * FROM shops WHERE slug=?').get(p.shopSlug),view=await listStoredInstagramSources(f.env,shop);assert.equal(view.summary.photos,1);assert.equal(view.sources[0].caption,'Original caption <img src=x>');
});
test('failed grouping can save captured photos without a new analysis or changed failed job',async t=>{
 const f=await fixture(t),p=await f.prepare(),job=await f.claim();await f.bridge(`jobs/${job.id}/fail`,{claimToken:job.claimToken,error:'analysis-failed'});
 assert.equal((await f.upload(job)).status,409);const r=await f.upload(job,'source-capture');assert.equal(r.status,200);const media=(await r.json()).media;
 assert.equal((await f.save(job,[f.source(media)])).status,200);assert.equal(f.db.prepare('SELECT status FROM instagram_import_jobs WHERE id=?').get(job.id).status,'failed');
 const data=await(await f.preview(p.previewToken)).json();assert.equal(data.products.length,1);assert.match(data.shop.description,/grouping could not finish/);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM instagram_import_jobs').get().n,1);
});
test('capture retries are idempotent and changed metadata or duplicate positions fail closed',async t=>{
 const f=await fixture(t);await f.prepare();const job=await f.claim(),media=(await(await f.upload(job,'source-capture')).json()).media,source=f.source(media);
 assert.equal((await f.save(job,[source])).status,200);assert.equal((await f.save(job,[source])).status,200);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM instagram_captured_posts').get().n,1);
 assert.equal((await f.save(job,[{...source,caption:'changed'}])).status,409);
 assert.equal((await f.save(job,[{...source,sourcePostId:'ig-Other',url:'https://www.instagram.com/p/Other/'}])).status,409);
});
test('capture requires bridge authentication, bounded metadata and exact-job assets',async t=>{
 const f=await fixture(t);await f.prepare();const one=await f.claim(),media=(await(await f.upload(one,'source-capture')).json()).media;
 assert.equal((await f.save(one,[f.source(media)],false)).status,401);
 for(const extra of [{url:'https://evil.example/leak'},{position:30},{caption:'x'.repeat(5001)},{photoMediaIds:[randomUUID()]},{videoMediaId:media.id}])assert.equal((await f.save(one,[f.source(media,extra)])).status,400);
 await f.bridge(`jobs/${one.id}/fail`,{claimToken:one.claimToken,error:'analysis-failed'});await f.prepare('second_capture');const two=await f.claim();assert.equal((await f.save(two,[f.source(media)])).status,400);
});
test('cancellation and withdrawal fence late writes and public captured media',async t=>{
 const f=await fixture(t),p=await f.prepare(),job=await f.claim(),media=(await(await f.upload(job,'source-capture')).json()).media;assert.equal((await f.save(job,[f.source(media)])).status,200);
 f.db.prepare("UPDATE instagram_import_jobs SET status='cancelled' WHERE id=?").run(job.id);assert.equal((await f.upload(job,'source-capture')).status,409);assert.equal((await f.save(job,[f.source(media)])).status,409);assert.equal((await(await f.preview(p.previewToken)).json()).products.length,0);assert.equal((await f.preview(p.previewToken,media.id)).status,404);
 f.db.prepare('UPDATE outreach_prospects SET revoked_at=1 WHERE id=?').run(p.id);assert.equal((await f.preview(p.previewToken)).status,404);
});

test('explicit photo repair replaces only source bindings and both stored-source views use the new photos',async t=>{
 const f=await fixture(t),p=await f.prepare(),job=await f.claim(),old=(await(await f.upload(job,'source-capture')).json()).media,replacement=(await(await f.upload(job,'source-capture')).json()).media;
 const source=f.source(old);assert.equal((await f.save(job,[source])).status,200);
 await f.bridge(`jobs/${job.id}/fail`,{claimToken:job.claimToken,error:'analysis-failed'});
 const before=f.db.prepare('SELECT * FROM instagram_captured_posts').get(),objects=f.db.prepare('SELECT id,object_key FROM media ORDER BY id').all();
 const input={sourcePostId:source.sourcePostId,expectedPhotoMediaIds:[old.id],photoMediaIds:[replacement.id]};
 const response=await f.repair(job,input);assert.equal(response.status,200,await response.clone().text());assert.deepEqual(await response.json(),{repaired:true,sourcePostId:source.sourcePostId,photoMediaIds:[replacement.id]});
 const after=f.db.prepare('SELECT * FROM instagram_captured_posts').get();
 for(const key of ['id','shop_id','job_id','source_post_id','source_url','position','caption','video_media_id','captured_at'])assert.equal(after[key],before[key]);
 assert.deepEqual(JSON.parse(after.photo_media_ids_json),[replacement.id]);assert.notEqual(after.input_hash,before.input_hash);
 const expectedHash=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify({...source,photoMediaIds:[replacement.id]})))).toString('hex');assert.equal(after.input_hash,expectedHash);
 const preview=await(await f.preview(p.previewToken)).json();assert.equal(preview.products[0].photos[0].url.endsWith('/'+replacement.id),true);
 assert.equal((await f.preview(p.previewToken,old.id)).status,404);assert.equal((await f.preview(p.previewToken,replacement.id)).status,200);
 const shop=f.db.prepare('SELECT * FROM shops WHERE id=?').get(job.shopId||before.shop_id);assert.deepEqual((await listStoredInstagramSources(f.env,shop)).sources[0].photos.map(photo=>photo.id),[replacement.id]);
 assert.equal((await f.repair(job,input)).status,200);assert.equal(f.db.prepare('SELECT input_hash FROM instagram_captured_posts').get().input_hash,expectedHash);
 assert.equal((await f.save(job,[source])).status,409);assert.equal((await f.save(job,[{...source,photoMediaIds:[replacement.id]}])).status,200);
 assert.equal(f.db.prepare('SELECT status FROM instagram_import_jobs WHERE id=?').get(job.id).status,'failed');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM products').get().n,0);
 assert.deepEqual(f.db.prepare('SELECT id,object_key FROM media ORDER BY id').all(),objects);
});

test('photo repairs require private bridge auth, an exact claim and bounded ready photo assets from that same job',async t=>{
 const f=await fixture(t);await f.prepare();const job=await f.claim(),old=(await(await f.upload(job,'source-capture')).json()).media,replacement=(await(await f.upload(job,'source-capture')).json()).media;
 const source=f.source(old);await f.save(job,[source]);const input={sourcePostId:source.sourcePostId,expectedPhotoMediaIds:[old.id],photoMediaIds:[replacement.id]};
 assert.equal((await f.repair(job,input,false)).status,401);assert.equal((await f.repair({...job,claimToken:randomUUID()},input)).status,409);
 for(const extra of [{sourcePostId:'bad source id'},{expectedPhotoMediaIds:[randomUUID()]},{photoMediaIds:Array.from({length:5},()=>randomUUID())},{photoMediaIds:[replacement.id,replacement.id]},{photoMediaIds:[randomUUID()]},{caption:'Do not replace captions'}]){
  const result=await f.repair(job,{...input,...extra});assert.equal(result.status,extra.expectedPhotoMediaIds?409:400,await result.clone().text());
 }
 assert.equal((await f.repair(job,{...input,sourcePostId:'ig-Missing'})).status,404);
 f.db.prepare('UPDATE instagram_import_assets SET ready=0 WHERE media_id=?').run(replacement.id);assert.equal((await f.repair(job,input)).status,400);
 f.db.prepare('UPDATE instagram_import_assets SET ready=1 WHERE media_id=?').run(replacement.id);f.db.prepare("UPDATE media SET kind='video' WHERE id=?").run(replacement.id);assert.equal((await f.repair(job,input)).status,400);f.db.prepare("UPDATE media SET kind='photo' WHERE id=?").run(replacement.id);
 await f.bridge(`jobs/${job.id}/fail`,{claimToken:job.claimToken,error:'analysis-failed'});await f.prepare('other_capture');const otherJob=await f.claim(),foreign=(await(await f.upload(otherJob,'source-capture')).json()).media;
 assert.equal((await f.repair(job,{...input,photoMediaIds:[foreign.id]})).status,400);assert.deepEqual(JSON.parse(f.db.prepare('SELECT photo_media_ids_json FROM instagram_captured_posts WHERE job_id=?').get(job.id).photo_media_ids_json),[old.id]);
});

test('stale and racing photo repairs never overwrite a newer binding',async t=>{
 const f=await fixture(t);await f.prepare();const job=await f.claim(),old=(await(await f.upload(job,'source-capture')).json()).media,one=(await(await f.upload(job,'source-capture')).json()).media,two=(await(await f.upload(job,'source-capture')).json()).media;
 const source=f.source(old);await f.save(job,[source]);const input={sourcePostId:source.sourcePostId,expectedPhotoMediaIds:[old.id],photoMediaIds:[one.id]};
 f.beforeRepair(()=>f.db.prepare('UPDATE instagram_captured_posts SET photo_media_ids_json=?,input_hash=? WHERE job_id=?').run(JSON.stringify([two.id]),'newer-repair',job.id));
 assert.equal((await f.repair(job,input)).status,409);assert.deepEqual(JSON.parse(f.db.prepare('SELECT photo_media_ids_json FROM instagram_captured_posts').get().photo_media_ids_json),[two.id]);
 assert.equal((await f.repair(job,input)).status,409);assert.equal(f.db.prepare('SELECT input_hash FROM instagram_captured_posts').get().input_hash,'newer-repair');
});

test('cancellation, prospect withdrawal and asset withdrawal fence a photo repair at the update statement',async t=>{
 for(const action of ['cancel','revoke','asset']){
  const f=await fixture(t),p=await f.prepare(),job=await f.claim(),old=(await(await f.upload(job,'source-capture')).json()).media,replacement=(await(await f.upload(job,'source-capture')).json()).media,source=f.source(old);
  await f.save(job,[source]);const input={sourcePostId:source.sourcePostId,expectedPhotoMediaIds:[old.id],photoMediaIds:[replacement.id]};
  const change=()=>{if(action==='cancel')f.db.prepare("UPDATE instagram_import_jobs SET status='cancelled' WHERE id=?").run(job.id);else if(action==='revoke')f.db.prepare('UPDATE outreach_prospects SET revoked_at=1 WHERE id=?').run(p.id);else f.db.prepare('UPDATE instagram_import_assets SET ready=0 WHERE media_id=?').run(replacement.id);};
  f.beforeRepair(change);assert.equal((await f.repair(job,input)).status,409);assert.deepEqual(JSON.parse(f.db.prepare('SELECT photo_media_ids_json FROM instagram_captured_posts').get().photo_media_ids_json),[old.id]);
  assert.equal((await f.repair(job,input)).status,action==='asset'?400:409);
 }
});

test('bad media can be quarantined without losing the original source post or replacing a customer product',async t=>{
 const f=await fixture(t),p=await f.prepare(),job=await f.claim(),photo=(await(await f.upload(job,'source-capture')).json()).media,movie=(await(await f.upload(job,'source-capture',null,{bytes:video,mime:'video/mp4'})).json()).media;
 const source=f.source(photo,{videoMediaId:movie.id});await f.save(job,[source]);
 const input={sourcePostId:source.sourcePostId,expectedPhotoMediaIds:[photo.id],photoMediaIds:[],expectedVideoMediaId:movie.id,videoMediaId:null};
 const result=await f.repair(job,input);assert.equal(result.status,200,await result.clone().text());assert.deepEqual(await result.json(),{repaired:true,sourcePostId:source.sourcePostId,photoMediaIds:[],videoMediaId:null});
 assert.equal((await f.repair(job,input)).status,200);
 const preview=await(await f.preview(p.previewToken)).json();assert.equal(preview.products.length,1);assert.deepEqual(preview.products[0].photos,[]);assert.equal(preview.products[0].reels[0].url,source.url);assert.equal(Object.hasOwn(preview.products[0].reels[0],'mediaUrl'),false);
 assert.equal((await f.preview(p.previewToken,photo.id)).status,404);assert.equal((await f.preview(p.previewToken,movie.id)).status,404);
 const saved=f.db.prepare('SELECT * FROM instagram_captured_posts').get();assert.equal(saved.source_url,source.url);assert.equal(saved.video_media_id,null);assert.equal(saved.caption,source.caption);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM products').get().n,0);
});

test('video repairs require paired fields, exact expected binding and a ready video from this job',async t=>{
 const f=await fixture(t);await f.prepare();const job=await f.claim(),photo=(await(await f.upload(job,'source-capture')).json()).media,movie=(await(await f.upload(job,'source-capture',null,{bytes:video,mime:'video/mp4'})).json()).media;
 const source=f.source(photo);await f.save(job,[source]);const input={sourcePostId:source.sourcePostId,expectedPhotoMediaIds:[photo.id],photoMediaIds:[photo.id]};
 assert.equal((await f.repair(job,{...input,videoMediaId:movie.id})).status,400);assert.equal((await f.repair(job,{...input,expectedVideoMediaId:null})).status,400);
 assert.equal((await f.repair(job,{...input,expectedVideoMediaId:null,videoMediaId:photo.id})).status,400);
 assert.equal((await f.repair(job,{...input,expectedVideoMediaId:randomUUID(),videoMediaId:movie.id})).status,409);
 f.db.prepare('UPDATE instagram_import_assets SET ready=0 WHERE media_id=?').run(movie.id);assert.equal((await f.repair(job,{...input,expectedVideoMediaId:null,videoMediaId:movie.id})).status,400);f.db.prepare('UPDATE instagram_import_assets SET ready=1 WHERE media_id=?').run(movie.id);
 await f.bridge(`jobs/${job.id}/fail`,{claimToken:job.claimToken,error:'analysis-failed'});await f.prepare('other_video');const otherJob=await f.claim(),foreign=(await(await f.upload(otherJob,'source-capture',null,{bytes:video,mime:'video/mp4'})).json()).media;
 assert.equal((await f.repair(job,{...input,expectedVideoMediaId:null,videoMediaId:foreign.id})).status,400);
 assert.equal((await f.repair(job,{...input,expectedVideoMediaId:null,videoMediaId:movie.id})).status,200);assert.equal(f.db.prepare('SELECT video_media_id FROM instagram_captured_posts WHERE job_id=?').get(job.id).video_media_id,movie.id);
});

test('all Instagram photo uploads reject browser screenshot or missing provenance before storing photos',async t=>{
 const f=await fixture(t);await f.prepare();const job=await f.claim();
 for(const purpose of [undefined,'source-capture'])for(const origin of [null,'instagram-visible-video-frame','browser-screenshot','unknown'])assert.equal((await f.upload(job,purpose,origin)).status,400);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM media').get().n,0);
 assert.equal((await f.upload(job,'source-capture','instagram-rendered-media')).status,200);assert.equal((await f.upload(job,'source-capture','instagram-decoded-video-frame')).status,200);
 assert.equal((await f.upload(job,'source-capture','instagram-decoded-video-frame',{bytes:video,mime:'video/mp4'})).status,400);
 assert.equal((await f.upload(job,'source-capture',null,{bytes:video,mime:'video/mp4'})).status,200);
 assert.equal((await f.upload(job)).status,200,'grouped imported photos also declare original-media provenance');
});

test('recover an interrupted post once with its original gallery and clean copy, then publish a rental with minimal facts',async t=>{
  const f=await fixture(t); await f.prepare(); const job=await f.claim();
  const media=(await(await f.upload(job,'source-capture')).json()).media;
  const caption='1,525 likes, 6 comments - boutique on October 7, 2026: "Bridal lehenga on rent.\n[bridalwear, couture]\n#Rent #Wedding".';
  await f.save(job,[f.source(media,{caption})]);
  const shop=f.db.prepare('SELECT * FROM shops').get();
  const capture=f.db.prepare('SELECT * FROM instagram_captured_posts').get();
  assert.equal(capture.caption,'Bridal lehenga on rent.');
  const {draftFromCapture}=await import('../platform/backend/instagram-captures.mjs');
  const {createD1Repository}=await import('../platform/backend/repository.mjs');
  const {updateCatalogProduct}=await import('../platform/backend/catalog-commands.mjs');
  const repository=createD1Repository(f.env.DB);
  const saved=await draftFromCapture(f.env,repository,shop,capture.id);
  assert.equal(saved.product.coverMediaId,media.id);assert.equal(saved.product.status,'draft');
  assert.equal((await draftFromCapture(f.env,repository,shop,capture.id)).product.id,saved.product.id);
  await assert.rejects(draftFromCapture(f.env,repository,{id:randomUUID()},capture.id),/unavailable/);
  const product=await updateCatalogProduct({repository,shop:{...shop,whatsapp_number:'919000000000'},id:saved.product.id,data:{version:1,title:'Rose lehenga',price:'2500',listingType:'rent',securityDeposit:'500',status:'published'}});
  assert.equal(product.security_deposit,'500');assert.equal(product.listing_type,'rent');assert.equal(product.fabric,'');
});
