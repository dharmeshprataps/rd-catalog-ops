import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,stat,rm,realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {repairInstagramSourceMedia} from '../scripts/repair-instagram-source-media.mjs';
const sha=value=>createHash('sha256').update(value).digest('hex');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP8z0AaYCJR/aiGUQ1DwwAAQWMBH6pE20QAAAAASUVORK5CYII=','base64');
function crc32(bytes){let crc=0xFFFFFFFF;for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^(0xEDB88320&-(crc&1));}return(crc^0xFFFFFFFF)>>>0;}
function chunk(type,data){const name=Buffer.from(type),header=Buffer.alloc(4),crc=Buffer.alloc(4);header.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([name,data])));return Buffer.concat([header,name,data,crc]);}
function frame(colour){const header=Buffer.alloc(13);header.writeUInt32BE(32);header.writeUInt32BE(32,4);header[8]=8;header[9]=2;const rows=Buffer.alloc(32*97,colour);for(let row=0;row<32;row++)rows[row*97]=0;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);}
const box=(type,payload)=>{const b=Buffer.alloc(4);b.writeUInt32BE(payload.length+8);return Buffer.concat([b,Buffer.from(type),payload]);},handler=Buffer.alloc(12);handler.write('vide',8);
const video=Buffer.concat([box('ftyp',Buffer.from('isom\0\0\0\0mp42','binary')),box('moov',Buffer.concat([box('mvhd',Buffer.alloc(20)),box('trak',box('mdia',box('hdlr',handler)))])),box('mdat',Buffer.alloc(4096))]);
async function fixture(t){
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'source-media-repair-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const jobId=randomUUID(),claimToken=randomUUID(),origin='https://catalog.example',settings={TRYON_SITE_ORIGIN:origin,TRYON_BRIDGE_SECRET:'q'.repeat(64)},batchId='instagram-bridge-'+jobId.replaceAll('-',''),batchDir=path.join(root,'workspace','batches',batchId),mediaDir=path.join(batchDir,'media'),directory=path.join(root,'workspace','media-repair',jobId);
 await mkdir(mediaDir,{recursive:true});
 const image=(filename,origin)=>({filename,origin,bytes:png.length,sha256:sha(png)}),direct=image('FirstPost-direct.png','instagram-rendered-media'),bad=image('FirstPost-frame-01.png','instagram-visible-video-frame'),badOther=image('SecondPost-frame-01.png','instagram-visible-video-frame');
 for(const photo of [direct,bad,badOther])await writeFile(path.join(mediaDir,photo.filename),png);
 await writeFile(path.join(mediaDir,'FirstPost.mp4'),video);
 const batch={id:batchId,sourcePosts:[{id:'ig-FirstPost',shortcode:'FirstPost',status:'captured',images:[direct,bad],video:{filename:'FirstPost.mp4',verified:true,verification:'ffprobe-frames-v1',durationSeconds:15,frameCount:90}},{id:'ig-SecondPost',shortcode:'SecondPost',status:'captured',images:[badOther],video:null}],items:[{id:'old-analysis',media:[{filename:bad.filename}]}],analysis:{status:'failed'}};
 const batchPath=path.join(batchDir,'batch.json');await writeFile(batchPath,JSON.stringify(batch));const oldBatch=await readFile(batchPath);
 const receiptDir=path.join(root,'workspace','instagram-bridge',sha(origin).slice(0,16),'receipts');await mkdir(receiptDir,{recursive:true});await writeFile(path.join(receiptDir,jobId+'.json'),JSON.stringify({id:jobId,origin,batchId,claimToken}));
 const snapshot={jobId,sources:[{sourcePostId:'ig-FirstPost',photoMediaIds:[randomUUID(),randomUUID()],videoMediaId:randomUUID()},{sourcePostId:'ig-SecondPost',photoMediaIds:[randomUUID()],videoMediaId:null}]},snapshotPath=path.join(root,'snapshot.json');await writeFile(snapshotPath,JSON.stringify(snapshot));
 let extracts=0,failSecond=false;const calls=[],remote=new Map(snapshot.sources.map(source=>[source.sourcePostId,source.photoMediaIds]));
 const extractFrames=async(file,{mediaDirectory,shortcode})=>{
  extracts++;assert.equal(file,path.join(mediaDir,'FirstPost.mp4'));const frames=[];
  for(let i=0;i<3;i++){const bytes=frame(80+i),filename=`${shortcode}-decoded-v1-frame-${i+1}.png`;await writeFile(path.join(mediaDirectory,filename),bytes);frames.push({filename,origin:'instagram-decoded-video-frame',bytes:bytes.length,sha256:sha(bytes),timeSeconds:i+1});}
  return frames;
 };
 const fetch=async(url,options)=>{
  assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');assert.equal(options.headers.authorization,'Bearer '+settings.TRYON_BRIDGE_SECRET);
  if(url.endsWith('/assets')){const form=options.body;assert.equal(form.get('claimToken'),claimToken);assert.equal(form.get('purpose'),'source-capture');assert.ok(['instagram-rendered-media','instagram-decoded-video-frame'].includes(form.get('photoOrigin')));assert.ok(form.get('file') instanceof Blob);calls.push({kind:'upload',assetKey:form.get('assetKey')});return Response.json({media:{id:randomUUID()}});}
  assert.equal(url,origin+`/api/platform/instagram-imports/bridge/jobs/${jobId}/sources/repair`);const body=JSON.parse(options.body);assert.equal(body.claimToken,claimToken);assert.equal(Object.hasOwn(body,'videoMediaId'),false);
  if(failSecond&&body.sourcePostId==='ig-SecondPost')return Response.json({error:'Private provider detail must never escape'}, {status:503});
  const current=remote.get(body.sourcePostId);assert.ok(JSON.stringify(current)===JSON.stringify(body.expectedPhotoMediaIds)||JSON.stringify(current)===JSON.stringify(body.photoMediaIds));remote.set(body.sourcePostId,body.photoMediaIds);calls.push({kind:'repair',sourcePostId:body.sourcePostId,photos:body.photoMediaIds});return Response.json({repaired:true,sourcePostId:body.sourcePostId,photoMediaIds:body.photoMediaIds});
 };
 const run=options=>repairInstagramSourceMedia({root,jobId,snapshotPath,settings,fetch,extractFrames,...options});
 return{root,jobId,claimToken,settings,batchId,batchPath,oldBatch,directory,snapshot,snapshotPath,run,calls,remote,extracts:()=>extracts,failSecond:value=>{failSecond=value;}};
}
test('dry run decodes existing verified video, retains direct media, quarantines legacy frames and never calls the network',async t=>{
 const f=await fixture(t),result=await f.run();assert.deepEqual(result,{status:'planned',posts:2,photos:4,postsWithoutCleanPhotos:1,videosPreserved:1,uploadedPhotos:0,repairedPosts:0});assert.equal(f.calls.length,0);assert.equal(f.extracts(),1);assert.deepEqual(await readFile(f.batchPath),f.oldBatch);
 const plan=JSON.parse(await readFile(path.join(f.directory,'plan.json')));assert.deepEqual(plan.sources[0].images.map(image=>image.filename),['FirstPost-direct.png','FirstPost-decoded-v1-frame-2.png','FirstPost-decoded-v1-frame-1.png','FirstPost-decoded-v1-frame-3.png']);assert.deepEqual(plan.sources[1].images,[]);
 for(const file of ['plan.json','ledger.json']){assert.equal((await stat(path.join(f.directory,file))).mode&0o777,0o600);assert.equal((await readFile(path.join(f.directory,file),'utf8')).includes(f.claimToken),false);}
 await f.run();assert.equal(f.extracts(),1,'a stable plan is reused without decoding again');
});
test('apply uploads new provenance-tagged bytes and CASes empty photos while keeping all source/video identities',async t=>{
 const f=await fixture(t),result=await f.run({apply:true});assert.equal(result.status,'applied');assert.equal(result.uploadedPhotos,4);assert.equal(result.repairedPosts,2);assert.deepEqual(f.remote.get('ig-SecondPost'),[]);
 const batch=JSON.parse(await readFile(f.batchPath));assert.equal(batch.sourcePosts[0].images[0].filename,'FirstPost-direct.png');assert.deepEqual(batch.sourcePosts[1].images,[]);assert.equal(batch.sourcePosts[0].rejectedImages[0].origin,'instagram-visible-video-frame');assert.equal(batch.sourcePosts[0].video.filename,'FirstPost.mp4');assert.equal(batch.analysis.status,'failed');assert.deepEqual(batch.items,[{id:'old-analysis',media:[{filename:'FirstPost-frame-01.png'}]}]);assert.equal(batch.mediaRepair.analysisRerun,false);
 assert.deepEqual(await readFile(path.join(f.directory,'batch.before-repair.json')),f.oldBatch);assert.equal((await stat(path.join(f.directory,'batch.before-repair.json'))).mode&0o777,0o600);
 const count=f.calls.length;await f.run({apply:true});assert.equal(f.calls.length,count);assert.equal(f.extracts(),1);
});
test('partial apply keeps upload receipts and resumes exact source repairs without regeneration or duplicate uploads',async t=>{
 const f=await fixture(t);f.failSecond(true);await assert.rejects(f.run({apply:true}),error=>error.message.startsWith('Source-media repair stopped')&&!error.message.includes(f.claimToken));assert.deepEqual(await readFile(f.batchPath),f.oldBatch);assert.equal(f.calls.filter(call=>call.kind==='upload').length,4);
 f.failSecond(false);const result=await f.run({apply:true});assert.equal(result.status,'applied');assert.equal(f.calls.filter(call=>call.kind==='upload').length,4);assert.equal(f.extracts(),1);assert.equal(f.calls.filter(call=>call.kind==='repair').length,2);
});
test('changed snapshot, wrong job and tampered local image bytes fail before network writes',async t=>{
 const f=await fixture(t);await assert.rejects(f.run({jobId:randomUUID()}));assert.equal(f.extracts(),0);await f.run();
 const modified={...f.snapshot,jobId:randomUUID()};await writeFile(f.snapshotPath,JSON.stringify(modified));await assert.rejects(f.run({apply:true}));assert.equal(f.calls.length,0);
 await writeFile(f.snapshotPath,JSON.stringify(f.snapshot));const plan=JSON.parse(await readFile(path.join(f.directory,'plan.json'))),photo=plan.sources[0].images[0];await writeFile(path.join(f.root,'workspace','batches',f.batchId,'media',photo.filename),Buffer.concat([png,Buffer.from('changed')]));await assert.rejects(f.run({apply:true}));assert.equal(f.calls.length,0);
});
test('tampered plan and concurrent local batch edits cannot reuse an approved repair ledger',async t=>{
 const f=await fixture(t);await f.run();const file=path.join(f.directory,'plan.json'),plan=JSON.parse(await readFile(file)),original=JSON.stringify(plan);plan.sources[0].images[0].origin='instagram-visible-video-frame';await writeFile(file,JSON.stringify(plan));await assert.rejects(f.run({apply:true}));assert.equal(f.calls.length,0);
 await writeFile(file,original);const batch=JSON.parse(f.oldBatch);batch.items.push({id:'new-local-change'});await writeFile(f.batchPath,JSON.stringify(batch));await assert.rejects(f.run({apply:true}));assert.equal(f.calls.length,0);
});
