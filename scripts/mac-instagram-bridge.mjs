#!/usr/bin/env node
/** Private, outbound-only Instagram intake bridge. Never publishes products. */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, mkdir, open, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPipelineService } from './lib/pipeline.mjs';
import { canonicalInstagramUrl, profileHandle, verifiedVideo, cleanSourcePhoto } from './lib/instagram.mjs';
import { buildIntakePlan } from './instagram-intake-plan.mjs';
import { validateBridgeSettings, loadBridgeSettings } from './mac-tryon-bridge.mjs';
import { validateMediaBytes } from '../platform/backend/service.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TERMINAL=new Set(['completed','failed','cancelled']);
const FILE=/^[A-Za-z0-9][A-Za-z0-9._-]{0,220}$/;
const hash=(value)=>createHash('sha256').update(value).digest('hex');
const sleep=(ms)=>new Promise(resolve=>setTimeout(resolve,ms));
const safeError=()=>new Error('The private Instagram worker could not continue. Check the local session and hosted connection.');
function stableUUID(value){const bytes=Buffer.from(hash(value).slice(0,32),'hex');bytes[6]=(bytes[6]&15)|0x50;bytes[8]=(bytes[8]&63)|0x80;const h=bytes.toString('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;}
async function privateJSON(file,value,exclusive=false){const target=exclusive?file:`${file}.${randomUUID()}.tmp`;const fd=await open(target,(exclusive?constants.O_EXCL:0)|constants.O_CREAT|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);try{await fd.writeFile(JSON.stringify(value));await fd.sync();}finally{await fd.close();}if(!exclusive)await rename(target,file);}
async function readPrivate(file,max){const fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);try{const info=await fd.stat();if(!info.isFile()||info.size>max)throw safeError();const data=await fd.readFile();if(data.length>max)throw safeError();return JSON.parse(data.toString('utf8'));}finally{await fd.close();}}
async function readResponse(response,max=128*1024){const reader=response.body?.getReader();let data;if(reader){const chunks=[];let size=0;try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw safeError();}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}data=Buffer.concat(chunks,size);}else{data=Buffer.from(await response.text());if(data.length>max)throw safeError();}try{return JSON.parse(data.toString('utf8'));}catch{throw safeError();}}
function validateClaim(job){
  if(!job||!UUID.test(job.id||'')||!UUID.test(job.claimToken||'')||!UUID.test(job.requestId||'')||!/^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/.test(job.shopSlug||'')||!Number.isInteger(job.limit)||job.limit<1||job.limit>100)throw safeError();
  const handle=profileHandle(job.profileUrl);return {...job,profileUrl:`https://www.instagram.com/${handle}/`};
}
function readiness(capability){const enabled=capability?.instagram?.available===true&&capability?.codex?.authenticated===true;return {enabled,maxPosts:100,instagramReady:capability?.instagram?.available===true,analysisReady:capability?.codex?.authenticated===true,message:enabled?'Instagram collection and garment analysis are ready.':'The local Instagram session or ChatGPT analysis login needs attention.'};}
function failureCode(local){const text=String(local?.error||'');if(/rate.limit|usage.limit|quota/i.test(text))return 'rate-limited';if(/ChatGPT|Codex|visual analysis|structured analysis/i.test(text))return 'analysis-failed';if(/login|sign.?in|challenge/i.test(text))return 'instagram-login-required';if(/private account|private profile/i.test(text))return 'private-profile';return 'analysis-failed';}

export function createInstagramBridge({root=process.cwd(),settings,fetch:fetcher=globalThis.fetch,pipeline:injectedPipeline,now=Date.now,wait=sleep,pollMs=5000,heartbeatMs=10000,uploadAttempts=3}={}){
  const config=validateBridgeSettings(settings??{});
  const pipeline=injectedPipeline??createPipelineService({root,codexBin:config.codexBin,runtimeRoot:settings?.INSTAGRAM_RUNTIME_ROOT});
  const bridgeRoot=path.join(root,'workspace','instagram-bridge'),store=path.join(bridgeRoot,hash(config.origin).slice(0,16)),receipts=path.join(store,'receipts');
  let stopping=false,busy=false,heartbeatBusy=false,activeLocalId;
  const receiptFile=id=>{if(!UUID.test(id||''))throw safeError();return path.join(receipts,`${id.toLowerCase()}.json`);};
  const resultFile=id=>path.join(store,`${id.toLowerCase()}-result.json`);
  const stamp=()=>new Date(now()).toISOString();
  const save=async(receipt)=>{receipt.updatedAt=stamp();await privateJSON(receiptFile(receipt.id),receipt);};
  const initialize=async()=>{await mkdir(receipts,{recursive:true,mode:0o700});for(const dir of [bridgeRoot,store,receipts])await chmod(dir,0o700);};
  const remote=async(endpoint,body={},multipart=false)=>{
    let response;try{response=await fetcher(`${config.origin}/api/platform/instagram-imports/bridge/${endpoint}`,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(multipart?60000:30000),headers:{authorization:`Bearer ${config.secret}`,...(!multipart?{'content-type':'application/json'}:{})},body:multipart?body:JSON.stringify(body)});}catch{throw safeError();}
    const value=await readResponse(response);
    if(!response.ok&&!(response.status===409&&value?.cancelled===true)){const cause=safeError();cause.status=response.status;throw cause;}
    return value;
  };
  const heartbeat=async(override)=>{if(heartbeatBusy)return;heartbeatBusy=true;try{const status=readiness(await pipeline.capabilities());await remote('heartbeat',{available:override??(!stopping&&status.enabled),reason:status.message});return status;}finally{heartbeatBusy=false;}};
  const progress=async(receipt,local)=>{
    const p=local?.progress,phase=p?.phase;
    const stage=phase===undefined||['discovering','capturing','queued'].includes(phase)?'collecting':'analyzing';
    const count=Number.isInteger(p?.completed)?Math.max(0,Math.min(400,p.completed)):0,total=Number.isInteger(p?.total)?Math.max(0,Math.min(400,p.total)):receipt.limit;
    return remote(`jobs/${receipt.id}/progress`,{claimToken:receipt.claimToken,stage,...(stage==='collecting'?{collected:Math.min(100,count)}:{analyzed:Math.min(100,count)}),total:Math.min(100,total),message:stage==='collecting'?'Collecting accessible Instagram posts.':'Inspecting garments and comparing product matches.'});
  };
  const finish=async(receipt,phase)=>{receipt.phase=phase;await save(receipt);return {status:phase};};
  const fail=async(receipt,code='worker-interrupted')=>{
    receipt.phase='failed-pending';receipt.failureCode=code;await save(receipt);
    try{const state=await remote(`jobs/${receipt.id}/fail`,{claimToken:receipt.claimToken,error:code});return finish(receipt,state.cancelled?'cancelled':'failed');}catch{return {status:'failed-pending'};}
  };
  const cancel=async(receipt)=>{if(receipt.localJobId)await pipeline.cancelJob?.(receipt.localJobId).catch(()=>{});return finish(receipt,'cancelled');};
  const load=async(id)=>{
    const receipt=await readPrivate(receiptFile(id),128*1024);
    if(receipt.id!==id||receipt.origin!==config.origin||!UUID.test(receipt.claimToken||'')||!UUID.test(receipt.requestId||'')||receipt.batchId!==`instagram-bridge-${id.toLowerCase().replaceAll('-','')}`||receipt.localJobId!==undefined&&!UUID.test(receipt.localJobId))throw safeError();
    return receipt;
  };
  const readAsset=async(batchId,filename)=>{
    if(!FILE.test(filename||''))throw safeError();const directory=path.join(root,'workspace','batches',batchId,'media');
    if(await realpath(directory)!==directory)throw safeError();const file=path.join(directory,filename);if(await realpath(file)!==file)throw safeError();
    const fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);try{const info=await fd.stat();if(!info.isFile()||info.size>25*1024*1024)throw safeError();const bytes=await fd.readFile();const type=validateMediaBytes(bytes);return {bytes,type};}finally{await fd.close();}
  };
  const captureSources=async(receipt)=>{
    if(receipt.sourceCaptureComplete)return {status:'captured'};
    let batch;
    try{batch=await readPrivate(path.join(root,'workspace','batches',receipt.batchId,'batch.json'),8*1024*1024);}catch(cause){if(cause.code==='ENOENT')return {status:'waiting'};throw cause;}
    if(batch.id!==receipt.batchId||batch.import?.status!=='complete')return {status:'waiting'};
    const posts=(batch.sourcePosts||[]).filter(post=>post.status==='captured').slice(0,receipt.limit);
    if(!posts.length)return {status:'waiting'};
    const photosByPost=new Map(posts.map(post=>[post.id,(post.images||[]).filter(cleanSourcePhoto).slice(0,4)]));
    const files=new Map();let size=0;
    receipt.capturedUploads??={};
    const add=async(filename,kind,evidence)=>{
      if(!filename||files.has(filename)||files.size>=100)return;
      if(kind==='photo'&&!cleanSourcePhoto(evidence))return;
      let asset;try{asset=await readAsset(receipt.batchId,filename);}catch{return;}
      if(asset.type.kind!==kind||size+asset.bytes.length>250*1024*1024)return;
      if(evidence?.sha256&&hash(asset.bytes)!==evidence.sha256)throw safeError();
      size+=asset.bytes.length;
      files.set(filename,{kind,assetKey:stableUUID(`${receipt.id}:${filename}`),sha256:hash(asset.bytes),...(kind==='photo'?{photoOrigin:evidence.origin}:{})});
    };
    // Preserve a representative photo for every post before extra angles/videos.
    for(const post of posts){const photo=photosByPost.get(post.id)[0];await add(photo?.filename,'photo',photo);}
    for(const post of posts)for(const photo of photosByPost.get(post.id).slice(1))await add(photo.filename,'photo',photo);
    for(const post of posts)if(verifiedVideo(post.video))await add(post.video.filename,'video');
    for(const [filename,file]of files){
      if(stopping)return {status:'waiting'};
      if(receipt.capturedUploads[file.assetKey]||receipt.captureStorageLimited)continue;
      const {bytes,type}=await readAsset(receipt.batchId,filename);if(hash(bytes)!==file.sha256)throw safeError();
      const form=new FormData();form.set('claimToken',receipt.claimToken);form.set('assetKey',file.assetKey);form.set('purpose','source-capture');form.set('file',new Blob([bytes],{type:type.mime}),filename);
      if(file.kind==='photo')form.set('photoOrigin',file.photoOrigin);
      try{
        const response=await remote(`jobs/${receipt.id}/assets`,form,true);
        if(!UUID.test(response?.media?.id||''))throw safeError();
        receipt.capturedUploads[file.assetKey]=response.media.id;await save(receipt);
      }catch(cause){if(cause.status!==429)throw cause;receipt.captureStorageLimited=true;await save(receipt);}
    }
    const uploaded=filename=>receipt.capturedUploads[files.get(filename)?.assetKey];
    const sources=posts.map((post,index)=>({sourcePostId:post.id,url:canonicalInstagramUrl(post.url),position:index,caption:String(post.caption||'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,' ').slice(0,5000),photoMediaIds:[...new Set(photosByPost.get(post.id).map(photo=>uploaded(photo.filename)).filter(Boolean))],videoMediaId:verifiedVideo(post.video)?uploaded(post.video.filename)||null:null}));
    for(let index=0;index<sources.length;index+=8)await remote(`jobs/${receipt.id}/sources`,{claimToken:receipt.claimToken,sources:sources.slice(index,index+8)});
    receipt.sourceCaptureComplete=true;await save(receipt);return {status:'captured',posts:sources.length};
  };
  const prepareResult=async(receipt)=>{
    const batchFile=path.join(root,'workspace','batches',receipt.batchId,'batch.json');
    if(await realpath(path.dirname(batchFile))!==path.dirname(batchFile))throw safeError();
    const batch=await readPrivate(batchFile,8*1024*1024);if(batch.id!==receipt.batchId)throw safeError();
    const trustedPhotos=new Map((batch.sourcePosts||[]).flatMap(post=>(post.images||[]).filter(cleanSourcePhoto).map(photo=>[photo.filename,photo])));
    const plan=buildIntakePlan(batch,{shopSlug:receipt.shopSlug,maxProducts:400});
    if (receipt.retry) {
      const result={galleryVersion:1,plan,files:[],bindings:[],mediaWarning:false};
      await privateJSON(resultFile(receipt.id),result);receipt.resultHash=hash(JSON.stringify(result));receipt.uploaded={};receipt.phase='upload-pending';await save(receipt);return result;
    }
    const itemMap=new Map(batch.items.map(item=>[item.id||item.slug,item]));
    const descriptors=new Map(),bindings=[];let totalBytes=0,mediaWarning=false;
    const add=async(filename,kind)=>{if(!filename){if(kind==='photo')mediaWarning=true;return null;}const evidence=trustedPhotos.get(filename);if(kind==='photo'&&!cleanSourcePhoto(evidence)){mediaWarning=true;return null;}if(descriptors.has(filename))return descriptors.get(filename).assetKey;if(descriptors.size>=100){mediaWarning=true;return null;}let bytes,type;try{({bytes,type}=await readAsset(receipt.batchId,filename));}catch{mediaWarning=true;return null;}if(type.kind!==kind||totalBytes+bytes.length>250*1024*1024){mediaWarning=true;return null;}if(evidence?.sha256&&hash(bytes)!==evidence.sha256)throw safeError();totalBytes+=bytes.length;const assetKey=stableUUID(`${receipt.id}:${filename}`);descriptors.set(filename,{filename,kind,mimeType:type.mime,size:bytes.length,sha256:hash(bytes),assetKey,...(kind==='photo'?{photoOrigin:evidence.origin}:{})});return assetKey;};
    const sources=plan.provenance.map(source=>{
      const item=itemMap.get(source.itemId),photoNames=[...new Set(item.media.filter(m=>m.kind==='source-photo'&&m.filename).map(m=>m.filename))];
      if(photoNames.length>24)mediaWarning=true;
      const reels=[],seen=new Set();
      for(const media of item.media.filter(m=>m.kind==='instagram-reel')){
        const url=canonicalInstagramUrl(media.url);if(!url||seen.has(url))continue;seen.add(url);
        if(reels.length>=12){mediaWarning=true;continue;}
        // The saved local video must be the very asset verified for this Reel.
        const verified=media.filename&&media.playback==='local-video'&&(batch.sourcePosts||[]).some(post=>post.id===media.sourcePostId&&post.video?.filename===media.filename&&verifiedVideo(post.video));
        reels.push({url,...(verified?{filename:media.filename}:{})});
      }
      return {photoNames:photoNames.slice(0,24),reels};
    });
    // Give every garment its representative cover before spending the shared
    // storage budget on extra angles and videos. Shared files upload only once.
    for(const [index,source]of plan.provenance.entries()){
      const cover=await add(sources[index].photoNames[0],'photo');
      bindings.push({requestId:source.requestId,photoAssetKeys:cover?[cover]:[],coverAssetKey:cover,reels:[]});
    }
    for(const [index,source]of sources.entries())for(const filename of source.photoNames.slice(1)){
      const key=await add(filename,'photo');if(key&&!bindings[index].photoAssetKeys.includes(key))bindings[index].photoAssetKeys.push(key);
    }
    for(const [index,source]of sources.entries())for(const reel of source.reels){
      const videoAssetKey=reel.filename?await add(reel.filename,'video'):null;
      bindings[index].reels.push({url:reel.url,...(videoAssetKey?{videoAssetKey}:{})});
    }
    const result={galleryVersion:1,plan,files:[...descriptors.values()],bindings,mediaWarning};
    await privateJSON(resultFile(receipt.id),result);receipt.resultHash=hash(JSON.stringify(result));receipt.uploaded={...(receipt.capturedUploads||{})};receipt.phase='upload-pending';await save(receipt);return result;
  };
  const uploadResult=async(receipt)=>{
    let result;try{result=await readPrivate(resultFile(receipt.id),4*1024*1024);if(hash(JSON.stringify(result))!==receipt.resultHash)throw safeError();}catch{return fail(receipt,'upload-failed');}
    // Old export receipts cannot silently reuse already-uploaded screenshot assets.
    if(result.files.some(file=>file.kind==='photo'&&!['instagram-rendered-media','instagram-decoded-video-frame'].includes(file.photoOrigin)))return fail(receipt,'upload-failed');
    try{
      if(receipt.phase!=='applying'){const state=await progress(receipt);if(state.cancelled)return cancel(receipt);}
      for(const file of result.files){
        if(stopping)return {status:'upload-pending'};
        if(receipt.uploaded[file.assetKey]||receipt.uploadsLimited)continue;
        const state=await progress(receipt);if(state.cancelled)return cancel(receipt);
        const {bytes,type}=await readAsset(receipt.batchId,file.filename);if(hash(bytes)!==file.sha256||bytes.length!==file.size||type.mime!==file.mimeType)throw safeError();
        const form=new FormData();form.set('claimToken',receipt.claimToken);form.set('assetKey',file.assetKey);form.set('file',new Blob([bytes],{type:type.mime}),file.filename);
        if(file.kind==='photo'){if(!['instagram-rendered-media','instagram-decoded-video-frame'].includes(file.photoOrigin))throw safeError();form.set('photoOrigin',file.photoOrigin);}
        let response;for(let attempt=0;attempt<uploadAttempts;attempt++){try{response=await remote(`jobs/${receipt.id}/assets`,form,true);break;}catch(cause){if(cause.status===429){receipt.uploadsLimited=true;await save(receipt);break;}if(attempt+1===uploadAttempts)throw cause;await wait(Math.min(1000*2**attempt,5000));}}
        if(receipt.uploadsLimited)continue;
        if(!UUID.test(response?.media?.id||''))throw safeError();receipt.uploaded[file.assetKey]=response.media.id;await save(receipt);
      }
      // A persisted pre-gallery result must keep its exact completion payload on
      // retries, including if its first completion page already reached D1.
      const assets=result.bindings.map(binding=>result.galleryVersion===1?{
        requestId:binding.requestId,
        photoMediaIds:binding.photoAssetKeys.map(key=>receipt.uploaded[key]).filter(Boolean),
        coverMediaId:receipt.uploaded[binding.coverAssetKey]||binding.photoAssetKeys.map(key=>receipt.uploaded[key]).find(Boolean)||null,
        reels:binding.reels.map(reel=>({url:reel.url,...(receipt.uploaded[reel.videoAssetKey]?{mediaId:receipt.uploaded[reel.videoAssetKey]}:{})})),
      }:{requestId:binding.requestId,...(receipt.uploaded[binding.photoAssetKey]?{photoMediaId:receipt.uploaded[binding.photoAssetKey]}:{}),...(receipt.uploaded[binding.videoAssetKey]?{videoMediaId:receipt.uploaded[binding.videoAssetKey]}:{})});
      // The immutable plan is reapplied only by the idempotent canonical backend, never by analysis.
      for(let page=0;page<250&&!stopping;page++){
        receipt.phase='applying';await save(receipt);
        const response=await remote(`jobs/${receipt.id}/complete`,{claimToken:receipt.claimToken,plan:result.plan,assets,mediaWarning:result.mediaWarning===true||receipt.uploadsLimited===true});
        if(response.cancelled)return cancel(receipt);
        if(!response.pending)return finish(receipt,'completed');
      }
      return {status:'upload-pending'};
    }catch{return {status:'upload-pending'};}
  };
  const resume=async(receipt)=>{
    if(TERMINAL.has(receipt.phase))return {status:receipt.phase};
    if(receipt.phase==='failed-pending')return fail(receipt,receipt.failureCode);
    if(['upload-pending','applying'].includes(receipt.phase))return uploadResult(receipt);
    let local;
    if(receipt.localJobId)try{local=await pipeline.getJob(receipt.localJobId);}catch{}
    if(!local){const matches=(await pipeline.listJobs()).filter(job=>job.batchId===receipt.batchId);if(matches.length===1&&matches[0].status==='complete'){local=matches[0];receipt.localJobId=local.id;await save(receipt);}}
    if(local?.status==='complete'){try{await prepareResult(receipt);return uploadResult(receipt);}catch{return fail(receipt,'upload-failed');}}
    // A restart is never permission to resubmit an uncertain account-backed analysis.
    return fail(receipt,'worker-interrupted');
  };
  async function analyzeSavedPost(job, receipt) {
    if (!UUID.test(job.retry.jobId) || canonicalInstagramUrl(job.retry.url)!==job.retry.url) throw safeError();
    const originalId='instagram-bridge-'+job.retry.jobId.replaceAll('-','');
    const original=await readPrivate(path.join(root,'workspace','batches',originalId,'batch.json'),8*1024*1024);
    const post=original.sourcePosts.find(item=>item.url===job.retry.url && item.status==='captured');
    if (!post || !post.images.some(cleanSourcePhoto)) throw Error('Saved image unavailable for analysis.');
    const directory=path.join(root,'workspace','batches',receipt.batchId);
    await mkdir(path.join(directory,'media'),{recursive:true,mode:0o700});
    const images=post.images.filter(cleanSourcePhoto).slice(0,4);
    for (const image of images) {
      const {bytes}=await readAsset(originalId,image.filename);
      if (image.sha256 && hash(bytes)!==image.sha256) throw safeError();
      const file=await open(path.join(directory,'media',image.filename),'wx',0o600);
      try { await file.writeFile(bytes); } finally { await file.close(); }
    }
    await privateJSON(path.join(directory,'batch.json'),{id:receipt.batchId,seller:original.seller,collection:original.collection,items:[],sourcePosts:[{...post,images,video:null}],status:'imported',analysis:{status:'pending'}},true);
    return pipeline.startAnalyze({batchId:receipt.batchId});
  }
  const processClaim=async(raw)=>{
    const job=validateClaim(raw),existing=await load(job.id).catch(cause=>{if(cause.code==='ENOENT')return null;throw cause;});
    if(existing){if(existing.requestId!==job.requestId||existing.claimToken!==job.claimToken)throw safeError();return resume(existing);}
    const receipt={version:1,id:job.id,origin:config.origin,claimToken:job.claimToken,requestId:job.requestId,shopSlug:job.shopSlug,profileUrl:job.profileUrl,limit:job.limit,batchId:`instagram-bridge-${job.id.toLowerCase().replaceAll('-','')}`,phase:'fenced',...(job.retry?{retry:true,sourceCaptureComplete:true}:{}),createdAt:stamp()};
    await privateJSON(receiptFile(receipt.id),receipt,true);
    try{
      const state=await progress(receipt);if(state.cancelled)return cancel(receipt);if(stopping)return fail(receipt);
      const local=job.retry ? await analyzeSavedPost(job,receipt) : await pipeline.startRun({profileUrl:job.profileUrl,limit:job.limit,batchId:receipt.batchId});
      if(!UUID.test(local?.id||'')||local.batchId!==receipt.batchId)throw safeError();receipt.localJobId=local.id;activeLocalId=local.id;receipt.phase='running';await save(receipt);
      for(;;){
        if(stopping){await pipeline.cancelJob?.(local.id);return fail(receipt);}
        const current=await pipeline.getJob(local.id),remoteState=await progress(receipt,current);if(remoteState.cancelled)return cancel(receipt);
        // Captures are transferred before the grouping result is required.
        // A transfer problem never causes a second account-backed analysis.
        await captureSources(receipt).catch(()=>{});
        if(current.status==='complete'){await prepareResult(receipt);return uploadResult(receipt);}
        if(!['queued','running'].includes(current.status))return fail(receipt,failureCode(current));
        await wait(pollMs);
      }
    }catch{if(receipt.localJobId)await pipeline.cancelJob?.(receipt.localJobId).catch(()=>{});return fail(receipt);}
    finally{activeLocalId=undefined;}
  };
  const withLock=async(operation)=>{
    await initialize();const filename=path.join(bridgeRoot,'worker.lock');let fd;
    try{fd=await open(filename,'wx',0o600);}catch(cause){if(cause.code!=='EEXIST')throw cause;const old=await readPrivate(filename,4096);if(!Number.isSafeInteger(old.pid)||old.pid<1)throw safeError();let alive=true;try{process.kill(old.pid,0);}catch(cause){if(cause.code==='ESRCH')alive=false;}if(alive)throw safeError();await rm(filename);fd=await open(filename,'wx',0o600);}
    const token=randomUUID();await fd.writeFile(JSON.stringify({pid:process.pid,token}));await fd.sync();await fd.close();
    try{return await operation();}finally{try{if((await readPrivate(filename,4096)).token===token)await rm(filename);}catch{}}
  };
  const runOnce=async()=>{
    if(busy)throw safeError();busy=true;
    try{return await withLock(async()=>{
      let pending;for(const name of(await readdir(receipts)).sort()){if(!/^[a-f0-9-]{36}\.json$/i.test(name))continue;const receipt=await load(name.slice(0,-5));if(!TERMINAL.has(receipt.phase)){pending=receipt;break;}}
      const capability=await heartbeat();if(pending)return resume(pending);if(stopping||!capability?.enabled)return {status:'unavailable'};
      const {job}=await remote('claim-with-source-retry');if(!job)return {status:'idle'};
      const timer=setInterval(()=>heartbeat().catch(()=>{}),heartbeatMs);timer.unref?.();try{return await processClaim(job);}finally{clearInterval(timer);}
    });}finally{busy=false;}
  };
  return {
    async check(){return readiness(await pipeline.capabilities());},runOnce,
    async captureSavedJob(id){return withLock(async()=>captureSources(await load(id)));},
    async run(){while(!stopping){try{await runOnce();}catch{}if(!stopping)await wait(heartbeatMs);}await heartbeat(false).catch(()=>{});},
    async stop(){stopping=true;if(activeLocalId)await pipeline.cancelJob?.(activeLocalId).catch(()=>{});}
  };
}

export async function main(argv=process.argv.slice(2),{root=process.cwd(),environment=process.env,log=console.log}={}){
  let filename='.env.bridge',mode='run',captureId;for(let i=0;i<argv.length;i++){if(argv[i]==='--config'&&argv[i+1])filename=argv[++i];else if(argv[i]==='--check')mode='check';else if(argv[i]==='--once')mode='once';else if(argv[i]==='--capture-job'&&UUID.test(argv[i+1]||'')){mode='capture';captureId=argv[++i];}else throw safeError();}
  const settings=await loadBridgeSettings(root,filename,environment),bridge=createInstagramBridge({root,settings});
  if(mode==='check'){const result=await bridge.check();log(JSON.stringify(result));return result;}
  if(mode==='capture'){const result=await bridge.captureSavedJob(captureId);log(JSON.stringify(result));return result;}
  const stop=()=>bridge.stop().catch(()=>{});process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try{if(mode==='once'){const result=await bridge.runOnce();log(JSON.stringify(result));return result;}log('The private Instagram import worker is running.');await bridge.run();}finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)main().catch(()=>{console.error(safeError().message);process.exitCode=1;});
