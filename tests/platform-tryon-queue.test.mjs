import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile, readdir } from 'node:fs/promises';
import { deflateSync, crc32 } from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { handleTryonRequest, decodeQueueImage } from '../platform/backend/tryon-queue.mjs';

const base='https://catalog.example';
const migrationRoot=new URL('../platform/hosted/drizzle/',import.meta.url);
const migration=(await Promise.all((await readdir(migrationRoot)).filter(n=>n.endsWith('.sql')).sort().map(n=>readFile(new URL(n,migrationRoot),'utf8')))).join('\n');
const chunk=(name,data)=>{const type=Buffer.from(name);const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([len,type,data,crc]);};
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(32);ihdr.writeUInt32BE(32,4);ihdr[8]=8;ihdr[9]=2;
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(Buffer.alloc(32*(32*3+1),250))),chunk('IEND',Buffer.alloc(0))]);
const dataUrl=`data:image/png;base64,${png.toString('base64')}`;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture(){
 const db=new DatabaseSync(':memory:');db.exec(migration);
 const DB={prepare(sql){let args=[];const stmt={bind(...values){args=values;return stmt;},async first(){return db.prepare(sql).get(...args)||null;},async all(){return{results:db.prepare(sql).all(...args)};},async run(){return{meta:{changes:db.prepare(sql).run(...args).changes}};}};return stmt;}};
 const objects=new Map();
 const BUCKET={async put(key,bytes,opts){objects.set(key,{bytes:Buffer.from(bytes),opts});},async delete(key){objects.delete(key);},async get(key){const x=objects.get(key);return x?{size:x.bytes.length,httpMetadata:x.opts?.httpMetadata,body:x.bytes,arrayBuffer:async()=>x.bytes.buffer.slice(x.bytes.byteOffset,x.bytes.byteOffset+x.bytes.length)}:null;}};
 const env={DB,BUCKET,TRYON_BRIDGE_SECRET:'ab'.repeat(32),TRYON_ALLOWED_SHOPS:'test-shop'};
 let time=Date.parse('2026-11-15T00:00:00Z');
 const shopId=randomUUID(), productId=randomUUID(), mediaId=randomUUID();
 db.prepare('INSERT INTO shops(id,owner_user_id,slug,name,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(shopId,'owner','test-shop','Test shop','2026-11-15','2026-11-15');
 db.prepare("INSERT INTO media(id,shop_id,object_key,mime_type,byte_size,kind,created_at) VALUES(?,?,?,?,?,'photo',?)").run(mediaId,shopId,'seller-photo','image/png',png.length,'2026-11-15');
 db.prepare("INSERT INTO products(id,shop_id,title,photo_media_id,status,created_at,updated_at) VALUES(?,?,?,?,'published',?,?)").run(productId,shopId,'Test garment',mediaId,'2026-11-15','2026-11-15');
 objects.set('seller-photo',{bytes:png,opts:{httpMetadata:{contentType:'image/png'}}});
 const request=(path='',{method='GET',data,token,user='shopper',origin=base,bridge=false}={})=>{
  const headers={}; if(user){headers['oai-authenticated-user-id']=user;headers['oai-authenticated-user-email']='shopper@example.com';}
  if(token)headers['x-tryon-token']=token;
  if(bridge)headers.authorization=`Bearer ${env.TRYON_BRIDGE_SECRET}`;
  if(!['GET','HEAD'].includes(method)){if(origin!==null)headers.origin=origin;headers['content-type']='application/json';}
  return handleTryonRequest(new Request(`${base}/api/platform/tryon${path?'/' + path:''}`,{method,headers,body:data===undefined?undefined:JSON.stringify(data)}),env,{now:()=>time});
 };
 const heartbeat=()=>request('bridge/heartbeat',{method:'POST',data:{available:true},bridge:true});
 const submit=(overrides={},opts={})=>request('',{method:'POST',data:{shopSlug:'test-shop',productId,photo:{dataUrl,fileName:'person.png'},consent:true,requestId:randomUUID(),...overrides},...opts});
 const queued=async(overrides={},opts={})=>{const r=await submit(overrides,opts);assert.equal(r.status,202,await r.clone().text());return r.json();};
 const claim=async()=>{const r=await request('bridge/claim',{method:'POST',data:{},bridge:true});assert.equal(r.status,200,await r.clone().text());return(await r.json()).job;};
 return{db,env,objects,request,heartbeat,submit,queued,claim,productId,mediaId,advance(ms){time+=ms;},close(){db.close();}};
}
test('real SQL queue requires consent, same-origin sign-in, approved store and live authenticated Mac',async()=>{
 const f=fixture();try{
  assert.equal((await f.request('config?shop=test-shop')).status,200);
  assert.equal((await f.submit({}, {user:null})).status,401);
  assert.equal((await f.submit({}, {origin:'https://attacker.example'})).status,403);
  assert.equal((await f.submit({consent:false})).status,400);
  assert.equal((await f.submit()).status,503);
  assert.equal((await f.request('bridge/heartbeat',{method:'POST',data:{available:true}})).status,401);
  await f.heartbeat();assert.equal((await(await f.request('config?shop=test-shop')).json()).available,true);
  f.env.TRYON_ALLOWED_SHOPS='';assert.equal((await f.submit()).status,503);
 }finally{f.close();}
});
test('queue is idempotent, hides private photos and atomically claims once',async()=>{
 const f=fixture();try{
  await f.heartbeat();const requestId=randomUUID();const queued=await f.queued({requestId});
  const duplicate=await f.queued({requestId});assert.equal(duplicate.id,queued.id);assert.equal(duplicate.token,queued.token);
  assert.equal((await f.request(queued.id)).status,404);
  const visible=await(await f.request(queued.id,{token:queued.token})).json();assert.equal(visible.status,'queued');assert.ok(!JSON.stringify(visible).includes('data:image'));
  const claims=await Promise.all([f.claim(),f.claim()]);assert.equal(claims.filter(Boolean).length,1);
  assert.equal((await f.submit()).status,429);
  const job=claims.find(Boolean);assert.equal(job.photo.dataUrl,dataUrl);assert.equal(job.garment.dataUrl,dataUrl);
 }finally{f.close();}
});
test('input is durable before a job becomes claimable',async()=>{
 const f=fixture();try{
  await f.heartbeat();let release,entered;const gate=new Promise(r=>release=r);const ready=new Promise(r=>entered=r);const original=f.env.BUCKET.put;
  f.env.BUCKET.put=async(...args)=>{entered();await gate;return original(...args);};
  const pending=f.submit();await ready;assert.equal(await f.claim(),null);release();assert.equal((await pending).status,202);assert.ok(await f.claim());
 }finally{f.close();}
});
test('result requires native proof, authenticated claim and private retrieval token; inputs removed',async()=>{
 const f=fixture();try{
  await f.heartbeat();const queued=await f.queued();const job=await f.claim();
  const path=`bridge/jobs/${job.id}/complete`;
  assert.equal((await f.request(path,{method:'POST',bridge:true,data:{claimToken:job.claimToken,result:{dataUrl},proof:{tool:'image_generation',sha256:'bad'}}})).status,400);
  const r=await f.request(path,{method:'POST',bridge:true,data:{claimToken:job.claimToken,result:{dataUrl},proof:{tool:'image_generation',sha256:digest(png)}}});assert.equal(r.status,200,await r.clone().text());
  assert.equal([...f.objects.keys()].some(k=>k.endsWith('/input')),false);
  const state=await(await f.request(job.id,{token:queued.token})).json();assert.equal(state.status,'succeeded');
  assert.equal((await f.request(`${job.id}/result`)).status,404);
  const image=await f.request(`${job.id}/result`,{token:queued.token});assert.equal(image.headers.get('cache-control'),'private, no-store');assert.deepEqual(Buffer.from(await image.arrayBuffer()),png);
  assert.equal(await f.claim(),null);
 }finally{f.close();}
});
test('cancellation fences completion and deletes late uploaded result',async()=>{
 const f=fixture();try{
  await f.heartbeat();const queued=await f.queued();const job=await f.claim();
  let release,entered;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);const original=f.env.BUCKET.put;
  f.env.BUCKET.put=async(...args)=>{if(args[0].includes('/result-')){entered();await gate;}return original(...args);};
  const pending=f.request(`bridge/jobs/${job.id}/complete`,{method:'POST',bridge:true,data:{claimToken:job.claimToken,result:{dataUrl},proof:{tool:'image_generation',sha256:digest(png)}}});
  await ready;assert.equal((await f.request(job.id,{method:'DELETE',token:queued.token,data:{}})).status,200);release();assert.equal((await pending).status,409);
  assert.equal([...f.objects.keys()].some(k=>k.startsWith('private-tryon/')),false);
 }finally{f.close();}
});
test('concurrent completion retries cannot delete the winning result',async()=>{
 const f=fixture();try{
  await f.heartbeat();const queued=await f.queued();const job=await f.claim();
  let release,entered;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);let attempts=0;const original=f.env.BUCKET.put;
  f.env.BUCKET.put=async(...args)=>{if(args[0].includes('/result-')){if(++attempts===2)entered();await gate;}return original(...args);};
  const data={claimToken:job.claimToken,result:{dataUrl},proof:{tool:'image_generation',sha256:digest(png)}};
  const one=f.request(`bridge/jobs/${job.id}/complete`,{method:'POST',bridge:true,data});
  const two=f.request(`bridge/jobs/${job.id}/complete`,{method:'POST',bridge:true,data});
  await ready;release();assert.equal((await one).status,200);assert.equal((await two).status,200);
  assert.equal([...f.objects.keys()].filter(k=>k.includes('/result-')).length,1);
  assert.equal((await f.request(`${job.id}/result`,{token:queued.token})).status,200);
  assert.equal((await f.request(`bridge/jobs/${job.id}/complete`,{method:'POST',bridge:true,data})).status,200);
 }finally{f.close();}
});
test('a removal that started before completion captures and removes the newly committed result',async()=>{
 const f=fixture();try{
  await f.heartbeat();const queued=await f.queued();const job=await f.claim();
  let release,entered;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);const original=f.env.DB.prepare;
  f.env.DB.prepare=sql=>{const stmt=original(sql);if(sql.startsWith("UPDATE tryon_jobs SET status='cancelled',updated_at")){const first=stmt.first;stmt.first=async()=>{entered();await gate;return first();};}return stmt;};
  const removal=f.request(job.id,{method:'DELETE',token:queued.token,data:{}});await ready;
  const completion=await f.request(`bridge/jobs/${job.id}/complete`,{method:'POST',bridge:true,data:{claimToken:job.claimToken,result:{dataUrl},proof:{tool:'image_generation',sha256:digest(png)}}});assert.equal(completion.status,200);
  release();assert.equal((await removal).status,200);assert.equal([...f.objects.keys()].some(k=>k.startsWith('private-tryon/')),false);
 }finally{f.close();}
});
test('unpublished references and interrupted generations never return to automatic queue',async()=>{
 const f=fixture();try{
  await f.heartbeat();await f.queued();f.db.prepare("UPDATE products SET status='draft'").run();assert.equal(await f.claim(),null);
  assert.equal([...f.objects.keys()].some(k=>k.endsWith('/input')),false);
  f.db.prepare("UPDATE products SET status='published'").run();await f.queued({}, {user:'second'});await f.claim();f.advance(21*60*1000);await f.heartbeat();assert.equal(await f.claim(),null);
  assert.equal(f.db.prepare("SELECT status FROM tryon_jobs WHERE user_id='second'").get().status,'failed');
 }finally{f.close();}
});
test('expiry removes private input and result; malformed photos are rejected',async()=>{
 const f=fixture();try{
  await f.heartbeat();const job=await f.queued();f.advance(25*60*60*1000);await f.heartbeat();assert.equal((await f.request(job.id,{token:job.token})).status,410);
  assert.equal([...f.objects.keys()].some(k=>k.startsWith('private-tryon/')),false);
  assert.throws(()=>decodeQueueImage('data:image/jpeg;base64,/9j/2Q=='));
 }finally{f.close();}
});

const gate=()=>{let release;const promise=new Promise(resolve=>{release=resolve;});return {promise,release};};
const completeData=job=>({claimToken:job.claimToken,result:{dataUrl},proof:{tool:'image_generation',sha256:digest(png)}});

test('an ambiguous input PUT retains its durable pointer until TTL cleanup', {timeout:5000}, async()=>{
 const f=fixture();try{
  await f.heartbeat();const requestId=randomUUID();const original=f.env.BUCKET.put;let inputWrites=0;
  f.env.BUCKET.put=async(...args)=>{await original(...args);if(args[0].endsWith('/input')){inputWrites++;throw new Error('Storage accepted input but its acknowledgement was lost.');}};
  const response=await f.submit({requestId});assert.equal(response.status,503);
  const row=f.db.prepare('SELECT * FROM tryon_jobs WHERE request_id=?').get(requestId);
  assert.equal(row.status,'failed');assert.equal(row.input_key,`private-tryon/${row.id}/input`);assert.equal(f.objects.has(row.input_key),true);
  const duplicate=await f.queued({requestId});assert.equal(duplicate.id,row.id);assert.equal(duplicate.status,'failed');assert.equal(inputWrites,1);assert.equal(await f.claim(),null);
  f.advance(25*60*60*1000);assert.equal((await f.heartbeat()).status,200);
  const expired=f.db.prepare('SELECT * FROM tryon_jobs WHERE id=?').get(row.id);
  assert.equal(expired.status,'cancelled');assert.equal(expired.input_key,null);assert.equal(f.objects.has(row.input_key),false);
  assert.equal([...f.objects.keys()].some(key=>key.startsWith('private-tryon/')),false);
 }finally{f.close();}
});

test('an ambiguous result PUT retains an attempt receipt and explicit deletion removes the committed object', {timeout:5000}, async()=>{
 const f=fixture();try{
  await f.heartbeat();const queued=await f.queued();const job=await f.claim();const original=f.env.BUCKET.put;
  f.env.BUCKET.put=async(...args)=>{await original(...args);if(args[0].includes('/result-'))throw new Error('Storage accepted result but its acknowledgement was lost.');};
  const response=await f.request(`bridge/jobs/${job.id}/complete`,{method:'POST',bridge:true,data:completeData(job)});assert.equal(response.status,500);
  const row=f.db.prepare('SELECT * FROM tryon_jobs WHERE id=?').get(job.id);
  assert.equal(row.status,'running');assert.equal(row.result_key,null);
  const receipts=f.db.prepare('SELECT * FROM tryon_objects WHERE job_id=?').all(job.id).filter(row=>row.object_key.includes('/result-'));assert.equal(receipts.length,1);assert.equal(f.objects.has(receipts[0].object_key),true);
  assert.equal((await f.request(job.id,{method:'DELETE',token:queued.token,data:{}})).status,200);
  assert.equal(f.objects.has(receipts[0].object_key),false);assert.equal([...f.objects.keys()].some(key=>key.startsWith(`private-tryon/${job.id}/`)),false);
  const removed=f.db.prepare('SELECT * FROM tryon_jobs WHERE id=?').get(job.id);assert.equal(removed.status,'cancelled');assert.equal(removed.input_key,null);assert.equal(removed.result_key,null);
  // The attempt key remains known in case an earlier PUT finishes after the delete.
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM tryon_objects WHERE object_key=?').get(receipts[0].object_key).count,1);
 }finally{f.close();}
});

test('a succeeded job retains a failed input deletion pointer and repeated completion cleans it without another result PUT', {timeout:5000}, async()=>{
 const f=fixture();try{
  await f.heartbeat();const queued=await f.queued();const job=await f.claim();const before=f.db.prepare('SELECT * FROM tryon_jobs WHERE id=?').get(job.id);
  const originalDelete=f.env.BUCKET.delete,originalPut=f.env.BUCKET.put;let failures=1,resultWrites=0;
  f.env.BUCKET.delete=async key=>{if(key===before.input_key&&failures-->0)throw new Error('Temporary private-input deletion failure.');return originalDelete(key);};
  f.env.BUCKET.put=async(...args)=>{if(args[0].includes('/result-'))resultWrites++;return originalPut(...args);};
  const path=`bridge/jobs/${job.id}/complete`,data=completeData(job);
  assert.equal((await f.request(path,{method:'POST',bridge:true,data})).status,500);
  const committed=f.db.prepare('SELECT * FROM tryon_jobs WHERE id=?').get(job.id);
  assert.equal(committed.status,'succeeded');assert.equal(committed.input_key,before.input_key);assert.equal(f.objects.has(committed.input_key),true);assert.equal(f.objects.has(committed.result_key),true);assert.equal(resultWrites,1);
  const repeated=await f.request(path,{method:'POST',bridge:true,data});assert.equal(repeated.status,200);assert.equal((await repeated.json()).alreadyCompleted,true);
  const cleaned=f.db.prepare('SELECT * FROM tryon_jobs WHERE id=?').get(job.id);
  assert.equal(cleaned.input_key,null);assert.equal(cleaned.result_key,committed.result_key);assert.equal(f.objects.has(before.input_key),false);assert.equal(f.objects.has(cleaned.result_key),true);assert.equal(resultWrites,1);
  assert.equal((await f.request(`${job.id}/result`,{token:queued.token})).status,200);
 }finally{f.close();}
});

test('a delayed failure cannot delete a result committed by the winning completion', {timeout:5000}, async()=>{
 const f=fixture(),entered=gate(),release=gate();let pending;
 try{
  await f.heartbeat();const queued=await f.queued();const job=await f.claim();const original=f.env.DB.prepare;
  f.env.DB.prepare=sql=>{const statement=original(sql);if(sql.startsWith("UPDATE tryon_jobs SET status='failed',error=?")){const first=statement.first;statement.first=async()=>{entered.release();await release.promise;return first();};}return statement;};
  pending=f.request(`bridge/jobs/${job.id}/fail`,{method:'POST',bridge:true,data:{claimToken:job.claimToken,error:'Worker stopped.'}});
  await entered.promise;
  const completion=await f.request(`bridge/jobs/${job.id}/complete`,{method:'POST',bridge:true,data:completeData(job)});assert.equal(completion.status,200);
  const winner=f.db.prepare('SELECT * FROM tryon_jobs WHERE id=?').get(job.id);assert.equal(winner.status,'succeeded');assert.equal(f.objects.has(winner.result_key),true);
  release.release();assert.equal((await pending).status,200);
  const final=f.db.prepare('SELECT * FROM tryon_jobs WHERE id=?').get(job.id);assert.equal(final.status,'succeeded');assert.equal(final.result_key,winner.result_key);assert.equal(f.objects.has(winner.result_key),true);
  assert.equal((await f.request(`${job.id}/result`,{token:queued.token})).status,200);
  assert.equal([...f.objects.keys()].filter(key=>key.includes('/result-')).length,1);
 }finally{release.release();if(pending)await pending;f.close();}
});

test('failure that wins before a delayed result PUT fences completion and cleans its late object', {timeout:5000}, async()=>{
 const f=fixture(),entered=gate(),release=gate();let pending;
 try{
  await f.heartbeat();const queued=await f.queued();const job=await f.claim();const original=f.env.BUCKET.put;
  f.env.BUCKET.put=async(...args)=>{if(args[0].includes('/result-')){entered.release();await release.promise;}return original(...args);};
  pending=f.request(`bridge/jobs/${job.id}/complete`,{method:'POST',bridge:true,data:completeData(job)});await entered.promise;
  assert.equal((await f.request(`bridge/jobs/${job.id}/fail`,{method:'POST',bridge:true,data:{claimToken:job.claimToken,error:'Worker stopped.'}})).status,200);
  assert.equal(f.db.prepare('SELECT status FROM tryon_jobs WHERE id=?').get(job.id).status,'failed');
  release.release();assert.equal((await pending).status,409);
  assert.equal([...f.objects.keys()].some(key=>key.startsWith(`private-tryon/${job.id}/`)),false);
  assert.equal((await f.request(`${job.id}/result`,{token:queued.token})).status,404);
 }finally{release.release();if(pending)await pending;f.close();}
});

test('expiry captures the latest result key when completion commits after the sweep first reads the job', {timeout:5000}, async()=>{
 const f=fixture(),putEntered=gate(),releasePut=gate(),expiryEntered=gate(),releaseExpiry=gate();let pendingCompletion,pendingExpiry;
 try{
  await f.heartbeat();const queued=await f.queued();const job=await f.claim();const originalPut=f.env.BUCKET.put,originalPrepare=f.env.DB.prepare;
  f.env.BUCKET.put=async(...args)=>{if(args[0].includes('/result-')){putEntered.release();await releasePut.promise;}return originalPut(...args);};
  f.env.DB.prepare=sql=>{const statement=originalPrepare(sql);if(sql.startsWith("UPDATE tryon_jobs SET status='cancelled', error='This preview expired.'")){const first=statement.first;statement.first=async()=>{expiryEntered.release();await releaseExpiry.promise;return first();};}return statement;};
  pendingCompletion=f.request(`bridge/jobs/${job.id}/complete`,{method:'POST',bridge:true,data:completeData(job)});await putEntered.promise;
  f.advance(25*60*60*1000);pendingExpiry=f.heartbeat();await expiryEntered.promise;
  releasePut.release();assert.equal((await pendingCompletion).status,200);
  const winner=f.db.prepare('SELECT * FROM tryon_jobs WHERE id=?').get(job.id);assert.equal(winner.status,'succeeded');assert.equal(f.objects.has(winner.result_key),true);
  releaseExpiry.release();assert.equal((await pendingExpiry).status,200);
  const expired=f.db.prepare('SELECT * FROM tryon_jobs WHERE id=?').get(job.id);assert.equal(expired.status,'cancelled');assert.equal(expired.input_key,null);assert.equal(expired.result_key,null);
  assert.equal(f.objects.has(winner.result_key),false);assert.equal([...f.objects.keys()].some(key=>key.startsWith(`private-tryon/${job.id}/`)),false);
  assert.equal((await f.request(job.id,{token:queued.token})).status,410);
 }finally{releasePut.release();releaseExpiry.release();if(pendingCompletion)await pendingCompletion;if(pendingExpiry)await pendingExpiry;f.close();}
});
