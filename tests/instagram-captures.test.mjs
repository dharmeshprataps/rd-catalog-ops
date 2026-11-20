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
async function fixture(t){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');t.after(()=>db.close());
 const dir=new URL('../platform/hosted/drizzle/',import.meta.url);for(const name of(await readdir(dir)).filter(name=>name.endsWith('.sql')).sort())db.exec(await readFile(new URL(name,dir),'utf8'));
 const objects=new Map(),DB={prepare(sql){let args=[];const s={bind(...values){args=values;return s;},async first(){return db.prepare(sql).get(...args)||null;},async all(){return{results:db.prepare(sql).all(...args)};},async run(){return s.sync();},sync(){return{meta:{changes:db.prepare(sql).run(...args).changes}};}};return s;},async batch(statements){db.exec('BEGIN IMMEDIATE');try{const r=statements.map(s=>s.sync());db.exec('COMMIT');return r;}catch(error){db.exec('ROLLBACK');throw error;}}};
 const env={DB,TRYON_BRIDGE_SECRET:secret,BUCKET:{async put(key,bytes){objects.set(key,new Uint8Array(bytes));},async get(key){return objects.has(key)?{body:objects.get(key)}:null;}}};
 const bridge=(p,data={},auth=true)=>handleInstagramImportRequest(new Request(`${base}/api/platform/instagram-imports/bridge/${p}`,{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:`Bearer ${secret}`}:{})},body:JSON.stringify(data)}),env);
 const prepare=async(handle='capture_shop')=>{const r=await bridge('prospects/prepare',{profileUrl:`https://www.instagram.com/${handle}/`});assert.ok(r.ok,await r.clone().text());return(await r.json()).prospect;};
 const claim=async()=>{const r=await bridge('claim');assert.ok(r.ok);return(await r.json()).job;};
 const upload=async(job,purpose)=>{const form=new FormData();form.set('claimToken',job.claimToken);form.set('assetKey',randomUUID());if(purpose)form.set('purpose',purpose);form.set('file',new Blob([png],{type:'image/png'}),'capture.png');return handleInstagramImportRequest(new Request(`${base}/api/platform/instagram-imports/bridge/jobs/${job.id}/assets`,{method:'POST',headers:{authorization:`Bearer ${secret}`},body:form}),env);};
 const source=(media,extra={})=>({sourcePostId:'ig-CaptureOne',url:'https://www.instagram.com/reel/CaptureOne/',position:0,caption:'Original caption <img src=x>',photoMediaIds:[media.id],videoMediaId:null,...extra});
 const save=(job,sources,auth=true)=>bridge(`jobs/${job.id}/sources`,{claimToken:job.claimToken,sources},auth);
 const preview=(token,media='')=>handleProspectPreview(new Request(`${base}/api/storefront/v1/previews/${token}${media?'/media/'+media:''}`),env);
 return{db,env,bridge,prepare,claim,upload,source,save,preview};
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
