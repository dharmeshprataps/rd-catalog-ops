import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {collectInstagramJob} from '../worker/collector.mjs';
import {png,mp4} from './media-fixtures.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
async function setup(t){
 const root=await realpath(await mkdtemp(path.join(tmpdir(),'v2-collector-test-')));t.after(()=>rm(root,{recursive:true,force:true}));const cache=path.join(root,'cache'),job={id:randomUUID(),leaseToken:'a'.repeat(64),input:{profileUrl:'https://www.instagram.com/sample_boutique/',limit:3}},batchId='v2-'+job.id,directory=path.join(cache,'collector/workspace/batches',batchId),media=path.join(directory,'media');await mkdir(media,{recursive:true});
 const sources=new Map(),assets=new Map(),uploads=[],calls=[],progress=[],completions=[];let failFilename=null;
 const remote=async(endpoint,body,multipart=false)=>{
  calls.push({endpoint,multipart});
  if(endpoint.endsWith('/source')){assert.equal(body.leaseToken,job.leaseToken);let source=sources.get(body.externalId);if(!source){source={id:randomUUID(),url:body.url,assetIds:[]};sources.set(body.externalId,source);}source.assetIds=[...new Set([...source.assetIds,...body.assetIds])];return{source:{id:source.id,url:source.url}};}
  if(endpoint.endsWith('/assets')){assert.equal(multipart,true);assert.equal(body.get('leaseToken'),job.leaseToken);assert.ok([...sources.values()].some(s=>s.id===body.get('sourceId')));assert.ok(['instagram_original','video_frame'].includes(body.get('provenance')));const file=body.get('file');uploads.push({filename:file.name,provenance:body.get('provenance'),quality:JSON.parse(body.get('quality')),parentAssetId:body.get('parentAssetId'),frameTimestampMs:body.get('frameTimestampMs')});if(file.name===failFilename)throw Error('Upload interrupted');const bytes=Buffer.from(await file.arrayBuffer()),sha=hash(bytes);if(!assets.has(sha))assets.set(sha,{id:randomUUID(),validationStatus:'ready'});return{asset:assets.get(sha)};}
  if(endpoint.endsWith('/complete')){completions.push(body.result);return{ok:true};}
  throw Error('Unexpected worker operation');
 };
 async function post(shortcode='SourceOne12',{colour=120,origin='instagram-rendered-media'}={}){const file=shortcode+'-01.png',bytes=png({colour});await writeFile(path.join(media,file),bytes);return{id:'ig-'+shortcode,shortcode,url:`https://www.instagram.com/reel/${shortcode}/`,kind:'reel',status:'captured',caption:'Original seller caption',images:[{filename:file,origin,sha256:hash(bytes),sourceVerification:'post-permalink-article'}],video:null};}
 const writeBatch=async(posts,status='running')=>writeFile(path.join(directory,'batch.json'),JSON.stringify({id:batchId,import:{status,profileUrl:job.input.profileUrl},sourcePosts:posts}));
 const options={job,root,cache,remote,progress:async value=>progress.push(structuredClone(value))};
 return{root,cache,job,directory,media,sources,assets,uploads,calls,progress,completions,post,writeBatch,options,failFile:name=>{failFilename=name;}};
}
test('captured posts transfer incrementally before a later Instagram login failure; local discovery is never saved progress',async t=>{
 const f=await setup(t);let transferredDuringCollection=false;
 const importer=async({onProgress})=>{
  await onProgress({phase:'discovering',completed:99,total:100});assert.equal(f.sources.size,0);assert.equal(f.progress.some(p=>p.saved>0),false);
  const source=await f.post();await f.writeBatch([source]);await onProgress({phase:'capturing',completed:1,total:3});
  assert.equal(f.sources.size,1);assert.equal(f.sources.get('SourceOne12').assetIds.length,1);transferredDuringCollection=true;
  throw Error('Instagram login required');
 };
 await assert.rejects(collectInstagramJob({...f.options,importer}),/login required/);assert.equal(transferredDuringCollection,true);assert.equal(f.uploads.length,1);assert.equal(f.completions.length,0);assert.equal(f.progress.at(-1).saved,1);assert.equal(f.progress.at(-1).usable,1);assert.equal(f.progress.every(p=>p.saved===undefined||p.saved<=1),true);
});
test('an importer error without a final progress callback still saves the captured prefix before propagating the error',async t=>{
 const f=await setup(t),importer=async()=>{await f.writeBatch([await f.post()]);throw Error('Instagram rate limited');};
 await assert.rejects(collectInstagramJob({...f.options,importer}),/rate limited/);assert.equal(f.sources.size,1);assert.equal(f.assets.size,1);assert.equal(f.progress.at(-1).saved,1);assert.equal(f.completions.length,0);
});
test('a completed cache reuses exact source bytes without another Instagram or AI run',async t=>{
 const f=await setup(t);await f.writeBatch([await f.post()], 'complete');let importerCalls=0;const importer=async()=>{importerCalls++;throw Error('Account-backed work must not repeat');};
 const first=await collectInstagramJob({...f.options,importer}),second=await collectInstagramJob({...f.options,importer});assert.deepEqual(first,{saved:1,usable:1});assert.deepEqual(second,first);assert.equal(importerCalls,0);assert.equal(f.sources.size,1);assert.equal(f.assets.size,1,'Cloud content hash receipts deduplicate replayed byte transfers');assert.equal(f.completions.length,2);
});
test('legacy browser screenshots keep their original link but never upload as garment media',async t=>{
 const f=await setup(t),post=await f.post('BlockedPost12',{origin:'instagram-visible-video-frame'});await f.writeBatch([post],'complete');
 assert.deepEqual(await collectInstagramJob({...f.options,importer:async()=>{throw Error('Unexpected browser call');}}),{saved:1,usable:0});assert.equal(f.uploads.length,0);assert.equal(f.sources.get(post.shortcode).url,post.url);assert.deepEqual(f.sources.get(post.shortcode).assetIds,[]);
});
test('an interrupted later file preserves already uploaded usable media and a cache retry creates no duplicate assets',async t=>{
 const f=await setup(t),post=await f.post(),second=await f.post('AnotherFrame12',{colour:90});post.images.push(second.images[0]);await f.writeBatch([post],'complete');f.failFile(second.images[0].filename);
 await assert.rejects(collectInstagramJob({...f.options,importer:async()=>{throw Error('Unexpected browser call');}}),/Upload interrupted/);assert.equal(f.sources.get(post.shortcode).assetIds.length,1);assert.equal(f.progress.at(-1).usable,1);assert.equal(f.completions.length,0);
 const original=f.sources.get(post.shortcode).assetIds[0];f.failFile(null);const result=await collectInstagramJob({...f.options,importer:async()=>{throw Error('Unexpected browser call');}});assert.deepEqual(result,{saved:1,usable:1});assert.equal(f.assets.size,2);assert.equal(f.sources.get(post.shortcode).assetIds.length,2);assert.equal(f.sources.get(post.shortcode).assetIds[0],original);
});
test('stopping collection prevents later posts or a false completion while retaining acknowledged content',async t=>{
 const f=await setup(t),controller=new AbortController(),one=await f.post(),two=await f.post('SourceTwo12',{colour:60});let stopAtUsable=false;
 const progress=async value=>{f.progress.push(structuredClone(value));if(value.usable===1){stopAtUsable=true;controller.abort();}};
 const importer=async({onProgress,signal})=>{assert.equal(signal,controller.signal);await f.writeBatch([one,two]);await onProgress({phase:'capturing',completed:2,total:3});};
 await assert.rejects(collectInstagramJob({...f.options,progress,signal:controller.signal,importer}),error=>error.name==='AbortError');assert.equal(stopAtUsable,true);assert.equal(f.sources.size,1);assert.equal(f.sources.has(one.shortcode),true);assert.equal(f.sources.has(two.shortcode),false);assert.equal(f.completions.length,0);
});
test('decoded frames preserve exact video bytes, parent hash and timestamp evidence',async t=>{
 const f=await setup(t),post=await f.post(),bytes=mp4(),sha=hash(bytes),filename='SourceOne12.mp4';await writeFile(path.join(f.media,filename),bytes);post.video={filename,verified:true,verification:'ffprobe-frames-v1',frameCount:30,durationSeconds:2,width:360,height:640};post.images[0]={...post.images[0],origin:'instagram-decoded-video-frame',timeSeconds:1,sourceVideo:{filename,sha256:sha}};await f.writeBatch([post],'complete');
 let validations=0;const videoValidator=async file=>{validations++;assert.equal(file,path.join(f.media,filename));return{verified:true,verification:'ffprobe-frames-v1',frameCount:30,durationSeconds:2,width:360,height:640};};
 const result=await collectInstagramJob({...f.options,videoValidator,importer:async()=>{throw Error('Unexpected browser call');}});assert.deepEqual(result,{saved:1,usable:1});assert.equal(validations,1);assert.equal(f.uploads[0].quality.sha256,sha);assert.equal(f.uploads[1].provenance,'video_frame');assert.equal(f.uploads[1].quality.parentSha256,sha);assert.equal(f.uploads[1].frameTimestampMs,'1000');assert.ok(f.uploads[1].parentAssetId);
});
