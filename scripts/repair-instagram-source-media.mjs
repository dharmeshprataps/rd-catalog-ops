#!/usr/bin/env node
/** Offline-only recovery: decoded source pixels, explicit remote CAS, no AI or scan. */
import {constants} from 'node:fs';
import {open,mkdir,chmod,readFile,rename,rm,realpath} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {loadBridgeSettings,validateBridgeSettings} from './mac-tryon-bridge.mjs';
import {cleanSourcePhoto,verifiedVideo,extractVerifiedVideoFrames} from './lib/instagram.mjs';
import {validateMediaBytes} from '../platform/backend/service.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const FILE=/^[A-Za-z0-9][A-Za-z0-9._-]{0,220}$/;
const SOURCE=/^[A-Za-z0-9._:-]{1,160}$/;
const sha=value=>createHash('sha256').update(value).digest('hex');
const digestJSON=value=>sha(JSON.stringify(value));
const failure=()=>new Error('Source-media repair stopped. Check the snapshot, unchanged local files, private receipt and hosted connection before retrying.');
function stableUUID(value){const b=Buffer.from(sha(value).slice(0,32),'hex');b[6]=(b[6]&15)|80;b[8]=(b[8]&63)|128;const s=b.toString('hex');return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`;}
async function bytes(file,max){const fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);try{const info=await fd.stat();if(!info.isFile()||info.size>max)throw failure();const value=await fd.readFile();if(value.length>max)throw failure();return value;}finally{await fd.close();}}
async function json(file,max=8*1024*1024){return JSON.parse((await bytes(file,max)).toString('utf8'));}
async function privateWrite(file,value,{exclusive=false,raw=false}={}){const tmp=exclusive?file:`${file}.${randomUUID()}.tmp`;const fd=await open(tmp,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);try{await fd.writeFile(raw?value:JSON.stringify(value,null,2));await fd.sync();}finally{await fd.close();}if(!exclusive)await rename(tmp,file);}
function snapshotView(value,jobId){
 if(!value||Object.keys(value).some(k=>!['jobId','sources'].includes(k))||value.jobId!==jobId||!Array.isArray(value.sources)||!value.sources.length||value.sources.length>100)throw failure();
 const ids=new Set();
 for(const source of value.sources){
  if(!source||Object.keys(source).length!==3||Object.keys(source).some(k=>!['sourcePostId','photoMediaIds','videoMediaId'].includes(k))||typeof source.sourcePostId!=='string'||!SOURCE.test(source.sourcePostId)||ids.has(source.sourcePostId)||!Array.isArray(source.photoMediaIds)||source.photoMediaIds.length>4||new Set(source.photoMediaIds).size!==source.photoMediaIds.length||source.photoMediaIds.some(id=>!UUID.test(id||''))||source.videoMediaId!==null&&!UUID.test(source.videoMediaId||''))throw failure();
  ids.add(source.sourcePostId);
 }
 return {jobId,sources:value.sources.map(source=>({sourcePostId:source.sourcePostId,photoMediaIds:source.photoMediaIds,videoMediaId:source.videoMediaId}))};
}
async function asset(mediaDirectory,filename,kind){
 if(!FILE.test(filename||''))throw failure();const file=path.join(mediaDirectory,filename);
 if(await realpath(file)!==file)throw failure();const content=await bytes(file,25*1024*1024),type=validateMediaBytes(content);
 if(type.kind!==kind)throw failure();return {content,type,sha256:sha(content),bytes:content.length};
}
const summary=(plan,ledger,applied)=>({status:applied?'applied':'planned',posts:plan.sources.length,photos:plan.sources.reduce((n,s)=>n+s.images.length,0),postsWithoutCleanPhotos:plan.sources.filter(s=>!s.images.length).length,videosPreserved:plan.sources.filter(s=>s.expected.videoMediaId).length,uploadedPhotos:Object.keys(ledger.uploads).length,repairedPosts:Object.keys(ledger.repairs).length});

export async function repairInstagramSourceMedia({root=process.cwd(),jobId,snapshotPath,apply=false,settings,fetch:fetcher=globalThis.fetch,extractFrames=extractVerifiedVideoFrames}={}){
 let lock,lockFile;
 try{
  root=await realpath(path.resolve(root));if(!UUID.test(jobId||'')||typeof snapshotPath!=='string')throw failure();jobId=jobId.toLowerCase();
  const config=validateBridgeSettings(settings??await loadBridgeSettings(root));
  const snapshot=snapshotView(await json(path.resolve(root,snapshotPath),128*1024),jobId),snapshotHash=digestJSON(snapshot);
  const receiptPath=path.join(root,'workspace','instagram-bridge',sha(config.origin).slice(0,16),'receipts',`${jobId}.json`),receipt=await json(receiptPath,128*1024);
  const batchId=`instagram-bridge-${jobId.replaceAll('-','')}`;
  if(receipt.id!==jobId||receipt.origin!==config.origin||receipt.batchId!==batchId||!UUID.test(receipt.claimToken||''))throw failure();
  const batchDirectory=path.join(root,'workspace','batches',batchId),mediaDirectory=path.join(batchDirectory,'media'),batchPath=path.join(batchDirectory,'batch.json');
  if(await realpath(batchDirectory)!==batchDirectory||await realpath(mediaDirectory)!==mediaDirectory)throw failure();
  const directory=path.join(root,'workspace','media-repair',jobId);await mkdir(directory,{recursive:true,mode:0o700});await chmod(path.dirname(directory),0o700);await chmod(directory,0o700);
  if(await realpath(directory)!==directory)throw failure();
  lockFile=path.join(directory,'repair.lock');
  try{lock=await open(lockFile,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);}catch{throw failure();}
  const planPath=path.join(directory,'plan.json'),ledgerPath=path.join(directory,'ledger.json');
  let plan,ledger;
  try{plan=await json(planPath);}catch(error){if(error.code!=='ENOENT')throw error;}
  const batchBytes=await bytes(batchPath,8*1024*1024),batch=JSON.parse(batchBytes.toString('utf8'));
  if(batch.id!==batchId||!Array.isArray(batch.sourcePosts))throw failure();
  if(!plan){
   const byId=new Map(batch.sourcePosts.map(post=>[post.id,post]));plan={version:1,jobId,origin:config.origin,batchId,snapshotHash,batchSha256:sha(batchBytes),sources:[]};
   for(const expected of snapshot.sources){
    const post=byId.get(expected.sourcePostId);if(!post||post.status!=='captured'||!post.shortcode||!Array.isArray(post.images))throw failure();
    const originals=post.images.filter(cleanSourcePhoto).filter(image=>image.origin==='instagram-rendered-media');
    let decoded=[];
    if(verifiedVideo(post.video)){
     await asset(mediaDirectory,post.video.filename,'video');
     decoded=await extractFrames(path.join(mediaDirectory,post.video.filename),{mediaDirectory,shortcode:post.shortcode,maxFrames:3});
     if(!Array.isArray(decoded)||decoded.some(image=>!cleanSourcePhoto(image)||image.origin!=='instagram-decoded-video-frame'))throw failure();
     decoded=decoded.length>=2?[decoded[1],decoded[0],...decoded.slice(2)]:decoded;
    }
    const images=[],seen=new Set();
    for(const image of [...originals,...decoded].slice(0,4)){
     if(seen.has(image.filename))continue;seen.add(image.filename);const file=await asset(mediaDirectory,image.filename,'photo');
     if(image.sha256&&image.sha256!==file.sha256||image.bytes&&image.bytes!==file.bytes)throw failure();
     images.push({...image,sha256:file.sha256,bytes:file.bytes,assetKey:stableUUID(`source-media-repair:v1:${jobId}:${image.filename}:${file.sha256}`)});
    }
    plan.sources.push({sourcePostId:post.id,expected,originalImages:post.images,images});
   }
   ledger={version:1,jobId,planHash:digestJSON(plan),uploads:{},repairs:{}};
   await privateWrite(planPath,plan,{exclusive:true});await privateWrite(ledgerPath,ledger,{exclusive:true});
  }else{
   if(plan.version!==1||plan.jobId!==jobId||plan.origin!==config.origin||plan.batchId!==batchId||plan.snapshotHash!==snapshotHash)throw failure();
   try{ledger=await json(ledgerPath);}catch(error){if(error.code!=='ENOENT'||sha(batchBytes)!==plan.batchSha256)throw error;ledger={version:1,jobId,planHash:digestJSON(plan),uploads:{},repairs:{}};await privateWrite(ledgerPath,ledger,{exclusive:true});}
   if(plan.version!==1||plan.jobId!==jobId||plan.origin!==config.origin||plan.batchId!==batchId||plan.snapshotHash!==snapshotHash||ledger.jobId!==jobId||ledger.planHash!==digestJSON(plan)||!ledger.uploads||!ledger.repairs||![plan.batchSha256,ledger.preparedBatchSha256,ledger.appliedBatchSha256].includes(sha(batchBytes))||plan.sources.length!==snapshot.sources.length)throw failure();
   if(ledger.preparedBatchSha256===sha(batchBytes)&&Object.keys(ledger.repairs).length===plan.sources.length&&!ledger.appliedBatchSha256){ledger.appliedBatchSha256=ledger.preparedBatchSha256;await privateWrite(ledgerPath,ledger);}
  }
  let total=0;const expectedMap=new Map(snapshot.sources.map(source=>[source.sourcePostId,source]));
  const files=new Map();for(const source of plan.sources){
   if(digestJSON(source.expected)!==digestJSON(expectedMap.get(source.sourcePostId))||!Array.isArray(source.images)||source.images.length>4)throw failure();
   for(const image of source.images){
    if(!cleanSourcePhoto(image)||!UUID.test(image.assetKey||''))throw failure();const file=await asset(mediaDirectory,image.filename,'photo');
    if(file.sha256!==image.sha256||file.bytes!==image.bytes||image.assetKey!==stableUUID(`source-media-repair:v1:${jobId}:${image.filename}:${file.sha256}`))throw failure();
    total+=file.bytes;if(total>250*1024*1024||files.size>=100)throw failure();files.set(image.assetKey,{image,...file});
   }
  }
  if(!apply)return summary(plan,ledger,false);
  const remote=async(endpoint,body,multipart=false)=>{
   let response;try{response=await fetcher(`${config.origin}/api/platform/instagram-imports/bridge/jobs/${jobId}/${endpoint}`,{method:'POST',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(multipart?60000:30000),headers:{authorization:`Bearer ${config.secret}`,...(multipart?{}:{'content-type':'application/json'})},body:multipart?body:JSON.stringify(body)});}catch{throw failure();}
   if(!response.ok)throw failure();const reader=response.body?.getReader();let text;
   if(reader){const chunks=[];let size=0;try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>128*1024){await reader.cancel();throw failure();}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}text=Buffer.concat(chunks,size).toString('utf8');}else{text=await response.text();if(Buffer.byteLength(text)>128*1024)throw failure();}return JSON.parse(text);
  };
  for(const [key,file]of files){
   if(ledger.uploads[key]){if(!UUID.test(ledger.uploads[key]))throw failure();continue;}
   const form=new FormData();form.set('claimToken',receipt.claimToken);form.set('assetKey',key);form.set('purpose','source-capture');form.set('photoOrigin',file.image.origin);form.set('file',new Blob([file.content],{type:file.type.mime}),file.image.filename);
   const response=await remote('assets',form,true);if(!UUID.test(response.media?.id||''))throw failure();ledger.uploads[key]=response.media.id;await privateWrite(ledgerPath,ledger);
  }
  for(const source of plan.sources){
   const desired=source.images.map(image=>ledger.uploads[image.assetKey]);if(desired.some(id=>!UUID.test(id||'')))throw failure();
   if(ledger.repairs[source.sourcePostId]){if(digestJSON(ledger.repairs[source.sourcePostId])!==digestJSON(desired))throw failure();continue;}
   const response=await remote('sources/repair',{claimToken:receipt.claimToken,sourcePostId:source.sourcePostId,expectedPhotoMediaIds:source.expected.photoMediaIds,photoMediaIds:desired});
   if(response.repaired!==true||response.sourcePostId!==source.sourcePostId||digestJSON(response.photoMediaIds)!==digestJSON(desired))throw failure();ledger.repairs[source.sourcePostId]=desired;await privateWrite(ledgerPath,ledger);
  }
  if(!ledger.appliedBatchSha256){
   if(sha(await bytes(batchPath,8*1024*1024))!==plan.batchSha256)throw failure();
   const backupPath=path.join(directory,'batch.before-repair.json');try{await privateWrite(backupPath,batchBytes,{exclusive:true,raw:true});}catch(error){if(error.code!=='EEXIST'||sha(await bytes(backupPath,8*1024*1024))!==plan.batchSha256)throw error;}
   const changes=new Map(plan.sources.map(source=>[source.sourcePostId,source]));
   for(const post of batch.sourcePosts){const source=changes.get(post.id);if(!source)continue;const cleanNames=new Set(source.images.map(image=>image.filename)),rejected=[...(post.rejectedImages||[]),...source.originalImages.filter(image=>!cleanNames.has(image.filename))];post.rejectedImages=[...new Map(rejected.map(image=>[`${image.filename}:${image.origin}`,image])).values()];post.images=source.images.map(({assetKey,...image})=>image);post.mediaRepair={version:1,jobId,source:'offline-decoded-video',repairedAt:new Date().toISOString()};}
   batch.mediaRepair={version:1,jobId,repairedAt:new Date().toISOString(),analysisRerun:false};const updated=JSON.stringify(batch,null,2);ledger.preparedBatchSha256=sha(updated);await privateWrite(ledgerPath,ledger);await privateWrite(batchPath,updated,{raw:true});ledger.appliedBatchSha256=ledger.preparedBatchSha256;await privateWrite(ledgerPath,ledger);
  }
  return summary(plan,ledger,true);
 }catch{throw failure();}finally{if(lock){await lock.close();await rm(lockFile,{force:true});}}
}

export async function main(argv=process.argv.slice(2),{root=process.cwd(),log=console.log}={}){
 let jobId,snapshotPath,apply=false;for(let i=0;i<argv.length;i++){if(argv[i]==='--job')jobId=argv[++i];else if(argv[i]==='--snapshot')snapshotPath=argv[++i];else if(argv[i]==='--apply')apply=true;else throw failure();}
 const result=await repairInstagramSourceMedia({root,jobId,snapshotPath,apply});log(JSON.stringify(result));return result;
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)main().catch(error=>{console.error(error.message);process.exitCode=1;});
