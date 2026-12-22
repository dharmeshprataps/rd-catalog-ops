import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createInstagramBridge } from '../scripts/mac-instagram-bridge.mjs';
const origin='https://catalog.example',secret='private-instagram-worker-secret-that-has-at-least-48-characters';
const settings={TRYON_SITE_ORIGIN:origin,TRYON_BRIDGE_SECRET:secret};
const hash=value=>createHash('sha256').update(value).digest('hex');
function crc32(bytes){let crc=0xFFFFFFFF;for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^(0xEDB88320&-(crc&1));}return(crc^0xFFFFFFFF)>>>0;}
function chunk(type,data){const name=Buffer.from(type),header=Buffer.alloc(4),crc=Buffer.alloc(4);header.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([name,data])));return Buffer.concat([header,name,data,crc]);}
function png(){const header=Buffer.alloc(13);header.writeUInt32BE(32);header.writeUInt32BE(32,4);header[8]=8;header[9]=2;const rows=Buffer.alloc(32*97,120);for(let row=0;row<32;row++)rows[row*97]=0;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);}
const photo=png();
const box=(type,body)=>{const header=Buffer.alloc(8);header.writeUInt32BE(body.length+8);header.write(type,4);return Buffer.concat([header,body]);};
const handler=Buffer.alloc(12);handler.write('vide',8);
const video=Buffer.concat([box('ftyp',Buffer.from('isom\0\0\0\0mp42','binary')),box('moov',Buffer.concat([box('mvhd',Buffer.alloc(20)),box('trak',box('mdia',box('hdlr',handler)))])),box('mdat',Buffer.alloc(4096))]);
function claim(overrides={}){return {id:randomUUID(),requestId:randomUUID(),claimToken:randomUUID(),shopSlug:'seller-shop',profileUrl:'https://www.instagram.com/seller_name/',limit:20,...overrides};}
async function fixture(t,{job=claim(),localStatus='complete',available=true,completeFailures=0,assetFailures=0,productCount=1,completionPageCount=2,progressCancelled=()=>false,pipelineOverrides={},fetchOverride,transformBatch}={}){
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'rd-instagram-bridge-')));t.after(()=>rm(root,{recursive:true,force:true}));
  const starts=[],calls=[],cancelled=[],locals=new Map(),uploadedIds=new Map();let completeTries=completeFailures,assetTries=assetFailures,completePages=0;
  const receiptFile=path.join(root,'workspace','instagram-bridge',hash(origin).slice(0,16),'receipts',`${job.id}.json`);
  const pipeline={
    async capabilities(){return {instagram:{available},codex:{authenticated:available}};},
    async startRun(parameters){
      starts.push(parameters);assert.equal(JSON.parse(await readFile(receiptFile,'utf8')).phase,'fenced');
      const id=randomUUID();locals.set(id,{id,batchId:parameters.batchId,status:localStatus,progress:{phase:'observing',completed:1,total:1}});
      const directory=path.join(root,'workspace','batches',parameters.batchId);await mkdir(path.join(directory,'media'),{recursive:true});await writeFile(path.join(directory,'media','cover.png'),photo);
      const batch={id:parameters.batchId,status:'review-required',analysis:{status:'complete',productCount},sourcePosts:[{id:'ig-ABCDE12',url:'https://www.instagram.com/reel/ABCDE12/'}],items:[{id:'product-test',state:'needs-seller-review',title:'Pink lehenga',source:{sourcePostIds:['ig-ABCDE12'],sourceUnitIds:['ig-ABCDE12:1']},design:{colour:'pink',category:'lehenga',embroidery:'Visible raised pale ornament'},facts:{price:{status:'seller-confirmed',value:'99999'}},media:[{kind:'source-photo',filename:'cover.png'},{kind:'instagram-reel',url:'https://www.instagram.com/reel/ABCDE12/',sourcePostId:'ig-ABCDE12',filename:'unverified.mp4'}]}]};
      if(productCount>1){
        const template=batch.items[0];
        batch.sourcePosts=Array.from({length:Math.ceil(productCount/4)},(_,index)=>({id:`ig-Source${index}`,url:`https://www.instagram.com/reel/Source${index}/`}));
        batch.items=Array.from({length:productCount},(_,index)=>{const post=batch.sourcePosts[Math.floor(index/4)],unit=index%4+1;return {...structuredClone(template),id:`product-${index}`,source:{sourcePostIds:[post.id],sourceUnitIds:[`${post.id}:${unit}`]},media:[{kind:'source-photo',filename:'cover.png'},{kind:'instagram-reel',url:post.url,sourcePostId:post.id}]};});
      }
      await transformBatch?.(batch,directory);
      // Fixture media declares the same original-photo provenance as the importer.
      for(const post of batch.sourcePosts){
        post.images??=[];
        for(const item of batch.items.filter(item=>item.source?.sourcePostIds?.includes(post.id)))for(const entry of item.media.filter(entry=>entry.kind==='source-photo')){
          if(!post.images.some(image=>image.filename===entry.filename))post.images.push({filename:entry.filename,origin:entry.origin||'instagram-rendered-media'});
        }
        for(const image of post.images)image.origin??='instagram-rendered-media';
      }
      await writeFile(path.join(directory,'batch.json'),JSON.stringify(batch));return locals.get(id);
    },
    async getJob(id){if(!locals.has(id))throw new Error('not found');return locals.get(id);},
    async listJobs(){return [...locals.values()];},async cancelJob(id){cancelled.push(id);},...pipelineOverrides
  };
  const fetcher=async(url,options)=>{
    const endpoint=new URL(url).pathname.replace('/api/platform/instagram-imports/bridge/',''),body=options.body instanceof FormData?options.body:JSON.parse(options.body);calls.push({url,options,endpoint,body});
    if(fetchOverride){const response=await fetchOverride({url,options,endpoint,body,calls});if(response!==undefined)return response;}
    if(endpoint==='heartbeat')return Response.json({ok:true});if(endpoint==='claim-with-source-retry')return Response.json({job});
    if(endpoint.endsWith('/progress'))return Response.json({cancelled:progressCancelled({starts,calls})});
    if(endpoint.endsWith('/assets')){if(assetTries-->0)throw new Error(`secret ${secret}`);const key=body.get('assetKey');if(!uploadedIds.has(key))uploadedIds.set(key,uploadedIds.size?randomUUID():'e44430b6-f9b6-4bfb-9f28-7ae757e444de');return Response.json({media:{id:uploadedIds.get(key)}});}
    if(endpoint.endsWith('/complete')){if(completeTries-->0)throw new Error(`secret ${secret}`);completePages++;return Response.json({cancelled:false,pending:completePages<completionPageCount});}
    if(endpoint.endsWith('/fail'))return Response.json({cancelled:false});throw new Error('Unexpected endpoint');
  };
  const options={root,settings,pipeline,fetch:fetcher,wait:async()=>{},pollMs:0,heartbeatMs:1000,uploadAttempts:2};
  return {root,job,starts,calls,cancelled,locals,pipeline,options,bridge:createInstagramBridge(options),receiptFile,receipt:()=>readFile(receiptFile,'utf8').then(JSON.parse)};
}

test('check is local only; unavailable account or Instagram session never claims',async t=>{
  const f=await fixture(t,{available:false});assert.equal((await f.bridge.check()).enabled,false);assert.equal(f.calls.length,0);assert.equal((await f.bridge.runOnce()).status,'unavailable');assert.equal(f.calls.some(c=>c.endpoint==='claim-with-source-retry'),false);assert.equal(f.starts.length,0);
});
test('source capture is saved before grouping export and its uploaded media is reused',async t=>{
  const f=await fixture(t,{transformBatch:async batch=>{
    batch.import={status:'complete'};
    Object.assign(batch.sourcePosts[0],{status:'captured',caption:'Original source',images:[{filename:'cover.png'}]});
  },fetchOverride:({endpoint})=>endpoint.endsWith('/sources')?Response.json({saved:1,totalCaptured:1}):undefined});
  assert.equal((await f.bridge.runOnce()).status,'completed');
  const capture=f.calls.find(call=>call.endpoint.endsWith('/sources'));
  assert.equal(capture.body.sources[0].url,'https://www.instagram.com/reel/ABCDE12/');
  assert.equal(capture.body.sources[0].photoMediaIds.length,1);
  assert.equal(f.calls.filter(call=>call.endpoint.endsWith('/assets')).length,1,'Grouping reuses the captured upload');
  assert.equal((await f.receipt()).sourceCaptureComplete,true);
});
test('saved sources can be recovered after analysis fails without repeating account-backed work',async t=>{
  const f=await fixture(t,{localStatus:'failed',transformBatch:async batch=>{
    batch.import={status:'complete'};
    Object.assign(batch.sourcePosts[0],{status:'captured',caption:'Already collected',images:[{filename:'cover.png'}]});
  },fetchOverride:({endpoint})=>endpoint.endsWith('/sources')?Response.json({saved:1,totalCaptured:1}):undefined});
  assert.equal((await f.bridge.runOnce()).status,'failed');
  assert.equal((await f.receipt()).sourceCaptureComplete,true);
  assert.equal((await f.bridge.captureSavedJob(f.job.id)).status,'captured');
  assert.equal(f.starts.length,1);
  assert.equal(f.calls.filter(call=>call.endpoint.endsWith('/sources')).length,1);
});
test('browser screenshots never upload through source capture or grouped product export',async t=>{
 const f=await fixture(t,{transformBatch:async batch=>{
  batch.import={status:'complete'};
  Object.assign(batch.sourcePosts[0],{status:'captured',caption:'A post behind a sign-up overlay',images:[{filename:'cover.png',origin:'instagram-visible-video-frame'}]});
 },fetchOverride:({endpoint})=>endpoint.endsWith('/sources')?Response.json({saved:1,totalCaptured:1}):undefined});
 assert.equal((await f.bridge.runOnce()).status,'completed');
 assert.equal(f.calls.filter(call=>call.endpoint.endsWith('/assets')).length,0);
 assert.deepEqual(f.calls.find(call=>call.endpoint.endsWith('/sources')).body.sources[0].photoMediaIds,[]);
 const completed=f.calls.find(call=>call.endpoint.endsWith('/complete')).body;
 assert.deepEqual(completed.assets[0].photoMediaIds,[]);assert.equal(completed.assets[0].coverMediaId,null);assert.equal(completed.mediaWarning,true);
});
test('profile claims validate host and limits before any account-backed call',async t=>{
  for(const profileUrl of ['https://evil.example/seller/','http://instagram.com/seller/','https://instagram.com/p/ABCDE12/','https://user:pass@instagram.com/seller/']){const f=await fixture(t,{job:claim({profileUrl})});await assert.rejects(f.bridge.runOnce());assert.equal(f.starts.length,0);}
  const f=await fixture(t,{job:claim({limit:101})});await assert.rejects(f.bridge.runOnce());assert.equal(f.starts.length,0);
});
test('fixed-origin outbound requests, durable receipt, verified media and private canonical draft plan',async t=>{
  const f=await fixture(t);assert.equal((await f.bridge.runOnce()).status,'completed');assert.equal(f.starts.length,1);assert.equal(f.starts[0].profileUrl,f.job.profileUrl);assert.equal(f.starts[0].limit,20);
  for(const c of f.calls){assert.equal(new URL(c.url).origin,origin);assert.equal(c.options.method,'POST');assert.equal(c.options.redirect,'error');assert.equal(c.options.credentials,'omit');assert.equal(c.options.headers.authorization,`Bearer ${secret}`);assert.equal(c.url.includes(secret),false);}
  const asset=f.calls.filter(c=>c.endpoint.endsWith('/assets'));assert.equal(asset.length,1,'unverified Reel bytes are not uploaded');assert.equal(asset[0].body.get('file').name,'cover.png');assert.equal(asset[0].body.get('claimToken'),f.job.claimToken);
  const complete=f.calls.filter(c=>c.endpoint.endsWith('/complete'));assert.equal(complete.length,2,'bounded completion pages reuse immutable payload');assert.deepEqual(complete[0].body,complete[1].body);assert.equal(complete[0].body.plan.requiresOwnerReview,true);assert.equal(complete[0].body.plan.commercialFacts,'unconfirmed');assert.equal(complete[0].body.plan.requests[0].draft.price,undefined);assert.deepEqual(complete[0].body.assets[0].photoMediaIds,['e44430b6-f9b6-4bfb-9f28-7ae757e444de']);assert.equal(complete[0].body.assets[0].coverMediaId,'e44430b6-f9b6-4bfb-9f28-7ae757e444de');assert.deepEqual(complete[0].body.assets[0].reels,[{url:'https://www.instagram.com/reel/ABCDE12/'}]);
  assert.equal((await stat(f.receiptFile)).mode&0o777,0o600);assert.equal((await f.receipt()).phase,'completed');assert.equal((await readFile(f.receiptFile,'utf8')).includes(secret),false);
  assert.equal((await f.bridge.runOnce()).status,'completed');assert.equal(f.starts.length,1,'replayed claim cannot resubmit analysis');
});
test('a lost completion response resumes only upload and uses stable canonical request IDs',async t=>{
  const f=await fixture(t,{completeFailures:1});assert.equal((await f.bridge.runOnce()).status,'upload-pending');assert.equal(f.starts.length,1);const first=f.calls.find(c=>c.endpoint.endsWith('/complete')).body;
  const resumed=createInstagramBridge({...f.options,pipeline:{...f.pipeline,async startRun(){throw new Error('analysis must not restart');}}});assert.equal((await resumed.runOnce()).status,'completed');assert.equal(f.starts.length,1);assert.equal(f.calls.filter(c=>c.endpoint.endsWith('/assets')).length,1);for(const c of f.calls.filter(c=>c.endpoint.endsWith('/complete')))assert.deepEqual(c.body,first);
});
test('grouped garments retain every source photo and Reel, with local video bound to its verified source',async t=>{
  const f=await fixture(t,{transformBatch:async(batch,directory)=>{
    await writeFile(path.join(directory,'media','back.png'),photo);await writeFile(path.join(directory,'media','detail.png'),photo);await writeFile(path.join(directory,'media','motion.mp4'),video);
    const primary=batch.items[0];
    batch.sourcePosts=[
      {id:'ig-ABCDE12',url:'https://www.instagram.com/reel/ABCDE12/',video:{filename:'motion.mp4',verified:true,verification:'ffprobe-frames-v1',frameCount:30,durationSeconds:10}},
      {id:'ig-SECOND22',url:'https://www.instagram.com/reel/SECOND22/'},
    ];
    primary.source={sourcePostIds:batch.sourcePosts.map(p=>p.id),sourceUnitIds:['ig-ABCDE12:1','ig-SECOND22:1']};
    primary.media=[{kind:'source-photo',filename:'cover.png'},{kind:'source-photo',filename:'back.png'},{kind:'source-photo',filename:'detail.png'},{kind:'source-photo',filename:'cover.png'},
      {kind:'instagram-reel',url:batch.sourcePosts[0].url,sourcePostId:'ig-ABCDE12',filename:'motion.mp4',playback:'local-video'},
      {kind:'instagram-reel',url:batch.sourcePosts[1].url,sourcePostId:'ig-SECOND22',filename:'motion.mp4',playback:'local-video'}];
  }});
  assert.equal((await f.bridge.runOnce()).status,'completed');
  const uploads=f.calls.filter(c=>c.endpoint.endsWith('/assets'));assert.deepEqual(uploads.map(c=>c.body.get('file').name),['cover.png','back.png','detail.png','motion.mp4']);
  const payload=f.calls.find(c=>c.endpoint.endsWith('/complete')).body,entry=payload.assets[0];
  assert.equal(entry.photoMediaIds.length,3);assert.equal(new Set(entry.photoMediaIds).size,3);assert.equal(entry.coverMediaId,entry.photoMediaIds[0]);assert.equal(entry.reels.length,2);
  assert.equal(entry.reels[0].url,'https://www.instagram.com/reel/ABCDE12/');assert.ok(entry.reels[0].mediaId);
  assert.deepEqual(entry.reels[1],{url:'https://www.instagram.com/reel/SECOND22/'});assert.equal(payload.mediaWarning,false);
});
test('import gallery bounds preserve 24 photos and 12 original Reel links with an explicit warning',async t=>{
  const f=await fixture(t,{transformBatch:async(batch,directory)=>{
    const photos=[];for(let i=0;i<25;i++){const filename=`angle-${i}.png`;await writeFile(path.join(directory,'media',filename),photo);photos.push({kind:'source-photo',filename});}
    batch.sourcePosts=Array.from({length:13},(_,i)=>({id:`ig-ReelSource${i}`,url:`https://www.instagram.com/reel/ReelSource${i}/`}));
    batch.items[0].source={sourcePostIds:batch.sourcePosts.map(p=>p.id),sourceUnitIds:batch.sourcePosts.map(p=>`${p.id}:1`)};
    batch.items[0].media=[...photos,...batch.sourcePosts.map(p=>({kind:'instagram-reel',url:p.url,sourcePostId:p.id}))];
  }});
  assert.equal((await f.bridge.runOnce()).status,'completed');const payload=f.calls.find(c=>c.endpoint.endsWith('/complete')).body;
  assert.equal(payload.assets[0].photoMediaIds.length,24);assert.equal(payload.assets[0].reels.length,12);assert.equal(payload.mediaWarning,true);
  assert.equal(f.calls.filter(c=>c.endpoint.endsWith('/assets')).length,24);assert.equal(f.starts.length,1);
});
test('persisted pre-gallery completion results retry with their exact legacy binding shape',async t=>{
  const f=await fixture(t),batchId=`instagram-bridge-${f.job.id.replaceAll('-','')}`,assetKey=randomUUID(),photoMediaId=randomUUID();
  await mkdir(path.dirname(f.receiptFile),{recursive:true});
  const result={plan:{schema:'rdai.instagram-intake-plan',version:1,requests:[{requestId:randomUUID()}]},files:[],bindings:[{requestId:randomUUID(),photoAssetKey:assetKey,videoAssetKey:null}],mediaWarning:false};
  await writeFile(path.join(path.dirname(path.dirname(f.receiptFile)),`${f.job.id}-result.json`),JSON.stringify(result));
  await writeFile(f.receiptFile,JSON.stringify({version:1,id:f.job.id,origin,claimToken:f.job.claimToken,requestId:f.job.requestId,shopSlug:f.job.shopSlug,batchId,phase:'applying',uploaded:{[assetKey]:photoMediaId},resultHash:hash(JSON.stringify(result))}));
  assert.equal((await f.bridge.runOnce()).status,'completed');assert.equal(f.starts.length,0);assert.equal(f.calls.some(c=>c.endpoint.endsWith('/assets')),false);
  for(const call of f.calls.filter(c=>c.endpoint.endsWith('/complete')))assert.deepEqual(call.body.assets,[{requestId:result.bindings[0].requestId,photoMediaId}]);
});
test('100 multi-outfit posts retain 400 private draft requests through 200 bounded completion pages',async t=>{
  const f=await fixture(t,{job:claim({limit:100}),productCount:400,completionPageCount:200});
  assert.equal((await f.bridge.runOnce()).status,'completed');
  assert.equal(f.starts.length,1,'A larger result must not repeat account-backed analysis');
  assert.equal(f.starts[0].limit,100);
  const complete=f.calls.filter(call=>call.endpoint.endsWith('/complete'));
  assert.equal(complete.length,200,'Two products per completion request requires all 200 pages');
  const original=complete[0].body,originalHash=hash(JSON.stringify(original));
  assert.equal(original.plan.requests.length,400);assert.equal(original.plan.provenance.length,400);
  assert.equal(new Set(original.plan.requests.map(request=>request.requestId)).size,400);
  assert.equal(new Set(original.plan.requests.map(request=>request.source.unitKey)).size,400);
  assert.equal(new Set(original.plan.requests.map(request=>request.source.url)).size,100);
  assert.equal(original.plan.requiresOwnerReview,true);assert.equal(original.plan.commercialFacts,'unconfirmed');
  assert.equal(original.assets.length,400);
  for(const call of complete)assert.equal(hash(JSON.stringify(call.body)),originalHash,'Every page must keep the same immutable result');
  assert.equal(f.calls.filter(call=>call.endpoint.endsWith('/assets')).length,1,'Shared source media is transferred once');
  assert.equal((await f.receipt()).phase,'completed');
  assert.equal((await f.bridge.runOnce()).status,'completed');assert.equal(f.starts.length,1);
});
test('media retries reuse the same stable key without repeating analysis',async t=>{
  const f=await fixture(t,{assetFailures:2});assert.equal((await f.bridge.runOnce()).status,'upload-pending');assert.equal((await createInstagramBridge(f.options).runOnce()).status,'completed');assert.equal(f.starts.length,1);const uploads=f.calls.filter(c=>c.endpoint.endsWith('/assets'));assert.equal(uploads.length,3);assert.equal(new Set(uploads.map(c=>c.body.get('assetKey'))).size,1);
});
test('media quota preserves analyzed drafts with original links and an explicit warning',async t=>{
  const f=await fixture(t,{fetchOverride:({endpoint})=>endpoint.endsWith('/assets')?Response.json({error:'quota'},{status:429}):undefined});assert.equal((await f.bridge.runOnce()).status,'completed');assert.equal(f.starts.length,1);const complete=f.calls.find(c=>c.endpoint.endsWith('/complete')).body;assert.equal(complete.mediaWarning,true);assert.deepEqual(complete.assets[0].photoMediaIds,[]);assert.equal(complete.assets[0].coverMediaId,null);assert.deepEqual(complete.assets[0].reels,[{url:'https://www.instagram.com/reel/ABCDE12/'}]);assert.match(complete.plan.requests[0].source.url,/instagram\.com\/reel/);assert.equal(f.calls.filter(c=>c.endpoint.endsWith('/assets')).length,1);
});
test('cancellation stops local pipeline and never exports or applies drafts',async t=>{
  const f=await fixture(t,{localStatus:'running',progressCancelled:({starts})=>starts.length>0});assert.equal((await f.bridge.runOnce()).status,'cancelled');assert.equal(f.cancelled.length,1);assert.equal(f.calls.some(c=>c.endpoint.endsWith('/complete')||c.endpoint.endsWith('/assets')),false);
});
test('interrupted account work fails safely on restart instead of resubmitting',async t=>{
  const f=await fixture(t);await mkdir(path.dirname(f.receiptFile),{recursive:true});const localJobId=randomUUID();await writeFile(f.receiptFile,JSON.stringify({version:1,id:f.job.id,origin,claimToken:f.job.claimToken,requestId:f.job.requestId,shopSlug:f.job.shopSlug,batchId:`instagram-bridge-${f.job.id.replaceAll('-','')}`,phase:'running',localJobId}));f.locals.set(localJobId,{id:localJobId,batchId:`instagram-bridge-${f.job.id.replaceAll('-','')}`,status:'interrupted'});
  assert.equal((await f.bridge.runOnce()).status,'failed');assert.equal(f.starts.length,0);assert.equal(f.calls.some(c=>c.endpoint==='claim-with-source-retry'),false);assert.equal(f.calls.find(c=>c.endpoint.endsWith('/fail')).body.error,'worker-interrupted');
});
test('only safe failure codes reach hosted API, never account logs or source captions',async t=>{
  const f=await fixture(t,{localStatus:'failed',pipelineOverrides:{async getJob(id){return {id,status:'failed',error:`Usage limit reached Bearer ${secret}`};}}});assert.equal((await f.bridge.runOnce()).status,'failed');const fail=f.calls.find(c=>c.endpoint.endsWith('/fail'));assert.equal(fail.body.error,'rate-limited');assert.equal(JSON.stringify(f.calls.map(c=>c.body)).includes('Usage limit'),false);
});
test('analysis login guidance is not misreported as an Instagram sign-in failure',async t=>{
  for(const [message,expected]of [
    ['ChatGPT visual analysis did not complete. Check your Codex login and available usage, then retry.','analysis-failed'],
    ['Your ChatGPT/Codex usage limit was reached. Check login later.','rate-limited'],
    ['Sign in to Instagram in the importer.','instagram-login-required'],
  ]){
    const f=await fixture(t,{localStatus:'failed',pipelineOverrides:{async getJob(id){return {id,status:'failed',error:message};}}});
    assert.equal((await f.bridge.runOnce()).status,'failed');
    assert.equal(f.calls.find(call=>call.endpoint.endsWith('/fail')).body.error,expected);
    assert.equal(f.starts.length,1,'A failed analysis is not automatically repeated');
  }
});
test('single worker lock prevents competing collectors using one local session',async t=>{
  const f=await fixture(t);const lock=path.join(f.root,'workspace','instagram-bridge','worker.lock');await mkdir(path.dirname(lock),{recursive:true});await writeFile(lock,JSON.stringify({pid:process.pid,token:randomUUID()}));await assert.rejects(f.bridge.runOnce());assert.equal(f.starts.length,0);assert.equal(f.calls.length,0);
});
