/** Incremental source transfer. Only acknowledged cloud records count as saved. */
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {importInstagramProfile,validateLocalVideo,verifiedVideo,cleanSourcePhoto,canonicalInstagramUrl,profileHandle} from '../../scripts/lib/instagram.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const FILE=/^[A-Za-z0-9][A-Za-z0-9._-]{0,220}$/;
const hash=value=>createHash('sha256').update(value).digest('hex');
async function readBounded(file,max){const fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);try{const info=await fd.stat();if(!info.isFile()||info.size>max)throw Error('The saved source media is invalid or exceeds its upload limit.');return await fd.readFile();}finally{await fd.close();}}
const videoProof=(bytes,value)=>({sha256:hash(bytes),verified:true,verification:'ffprobe-frames-v1',width:value.width,height:value.height,durationMs:Math.round(value.durationSeconds*1000),frameCount:value.frameCount});

export async function collectInstagramJob({job,root,cache=path.join(root,'workspace/v2/worker-cache'),remote,progress=async()=>{},signal,shouldStop=()=>false,importer=importInstagramProfile,videoValidator=validateLocalVideo}={}){
 if(!UUID.test(job?.id||'')||typeof job?.leaseToken!=='string'||!job.input||!Number.isInteger(job.input.limit)||job.input.limit<1||job.input.limit>100||typeof remote!=='function')throw Error('Use a valid leased Instagram import job.');
 const handle=profileHandle(job.input.profileUrl),batchId='v2-'+job.id,collectorRoot=path.join(cache,'collector'),directory=path.join(collectorRoot,'workspace/batches',batchId),mediaDirectory=path.join(directory,'media');
 const registered=new Map(),processed=new Set(),usable=new Set(),uploaded=new Map();
 function checkStop(){if(signal?.aborted||shouldStop()){const error=Error('Instagram collection stopped. Already saved content is preserved.');error.name='AbortError';throw error;}}
 async function checkpoint(){let batch;try{batch=JSON.parse((await readBounded(path.join(directory,'batch.json'),8*1024*1024)).toString('utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}if(batch.id!==batchId||!Array.isArray(batch.sourcePosts)||batch.import?.profileUrl&&profileHandle(batch.import.profileUrl)!==handle)throw Error('The saved collection belongs to a different source.');return batch;}
 async function sourceProgress(){checkStop();await progress({saved:registered.size,usable:usable.size,total:job.input.limit,message:'Original content is saved. Choose covers and create product drafts.'});}
 async function transferPost(post){
  checkStop();
  const url=canonicalInstagramUrl(post.url),shortcode=url?.split('/').filter(Boolean).at(-1);
  if(!url||post.shortcode!==shortcode||!Array.isArray(post.images))throw Error('The saved media does not match its original post.');
  if(processed.has(shortcode))return;
  const metadata={publishedAt:post.publishedAt||null,sourceVerification:post.video?.sourceVerification||post.images.find(cleanSourcePhoto)?.sourceVerification||'verified-local-source'};
  const sourceInput={leaseToken:job.leaseToken,externalId:shortcode,url,caption:String(post.caption||'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,' ').slice(0,5000),metadata};
  let sourceId=registered.get(shortcode);
  if(!sourceId){
   const response=await remote('jobs/'+job.id+'/source',{...sourceInput,assetIds:[]});checkStop();
   if(!UUID.test(response.source?.id||''))throw Error('The source could not be registered.');sourceId=response.source.id;registered.set(shortcode,sourceId);await sourceProgress();
  }
  let videoId=null,videoHash=null;const ids=[];
  async function content(filename){if(!FILE.test(filename||''))throw Error('The saved source filename is invalid.');return readBounded(path.join(mediaDirectory,filename),25*1024*1024);}
  async function upload(filename,bytes,provenance,quality,parentAssetId,frameTimestampMs){
   checkStop();const key=`${sourceId}:${filename}:${hash(bytes)}:${provenance}`;if(uploaded.has(key))return uploaded.get(key);
   const form=new FormData();form.set('leaseToken',job.leaseToken);form.set('sourceId',sourceId);form.set('provenance',provenance);form.set('quality',JSON.stringify(quality));if(parentAssetId)form.set('parentAssetId',parentAssetId);if(frameTimestampMs!==undefined)form.set('frameTimestampMs',String(frameTimestampMs));form.set('file',new Blob([bytes]),filename);
   const response=await remote('jobs/'+job.id+'/assets',form,true);checkStop();if(!UUID.test(response.asset?.id||''))throw Error('The source upload could not be verified.');uploaded.set(key,response.asset);return response.asset;
  }
  async function attach(){checkStop();await remote('jobs/'+job.id+'/source',{...sourceInput,assetIds:[...new Set(ids)]});checkStop();if(ids.some(id=>id!==videoId))usable.add(shortcode);await sourceProgress();}
  try{
   if(verifiedVideo(post.video)){
    const bytes=await content(post.video.filename),decoded=await videoValidator(path.join(mediaDirectory,post.video.filename));checkStop();const asset=await upload(post.video.filename,bytes,'instagram_original',videoProof(bytes,decoded));videoId=asset.id;videoHash=hash(bytes);ids.push(videoId);
   }
   const clean=post.images.filter(cleanSourcePhoto),direct=clean.filter(image=>image.origin==='instagram-rendered-media'),frames=clean.filter(image=>image.origin==='instagram-decoded-video-frame');const selected=[...direct,...(frames.length>=2?[frames[1],frames[0],...frames.slice(2)]:frames)].slice(0,4);
   for(const image of selected){
    checkStop();const bytes=await content(image.filename);if(image.sha256&&hash(bytes)!==image.sha256)throw Error('The source photo changed.');
    let asset;
    if(image.origin==='instagram-decoded-video-frame'){
     if(!videoId||image.sourceVideo?.sha256!==videoHash)continue;
     if(!Number.isFinite(image.timeSeconds)||image.timeSeconds<0)throw Error('The saved video frame timestamp is invalid.');
     asset=await upload(image.filename,bytes,'video_frame',{sourceVerification:metadata.sourceVerification,sourceUrl:url,parentSha256:videoHash},videoId,Math.round(image.timeSeconds*1000));
    }else asset=await upload(image.filename,bytes,'instagram_original',{sourceVerification:metadata.sourceVerification,sourceUrl:url});
    ids.push(asset.id);
   }
   await attach();processed.add(shortcode);
  }catch(error){
   // A later file failure must not hide an already uploaded usable image.
   if(ids.length&&!signal?.aborted&&!shouldStop())try{await attach();}catch{/* The original failure is retained; every remote write remains lease-fenced. */}
   throw error;
  }
 }
 async function flush(batch){if(!batch)return;checkStop();for(const post of batch.sourcePosts.filter(post=>post.status==='captured').slice(0,job.input.limit))await transferPost(post);}
 let serial=Promise.resolve();
 const flushCheckpoint=()=>{const task=serial.catch(()=>{}).then(async()=>{checkStop();await flush(await checkpoint());});serial=task;return task;};
 let batch=await checkpoint();await flush(batch);checkStop();
 if(batch?.import?.status!=='complete'){
  let collectionError;
  try{
   await importer({root:collectorRoot,profileUrl:job.input.profileUrl,limit:job.input.limit,batchId,signal,onProgress:async value=>{
    checkStop();
    // Discovery/capture counters refer to local work. They never become cloud saved counts.
    await progress({total:job.input.limit,message:value.phase==='capturing'?'Collecting and saving original source media.':'Collecting accessible source posts.'});
    await flushCheckpoint();
   }});
  }catch(error){collectionError=error;}
  checkStop();await flushCheckpoint();
  if(collectionError)throw collectionError;
  batch=await checkpoint();if(batch?.import?.status!=='complete')throw Error('Instagram collection stopped before its checkpoint was complete.');
 }
 await flushCheckpoint();checkStop();
 const result={saved:registered.size,usable:usable.size};await remote('jobs/'+job.id+'/complete',{leaseToken:job.leaseToken,result});return result;
}
