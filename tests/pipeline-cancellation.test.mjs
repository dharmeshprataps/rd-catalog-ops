import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createPipelineService } from '../scripts/lib/pipeline.mjs';

test('cancelling profile collection aborts the importer instead of starting analysis',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'rd-pipeline-cancel-'));t.after(()=>rm(root,{recursive:true,force:true}));let entered,signalSeen,analysisCalls=0;const ready=new Promise(resolve=>entered=resolve);
  const pipeline=createPipelineService({root,importer:async({signal})=>{signalSeen=signal;entered();return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}));},runner:async()=>{analysisCalls++;throw new Error('no analysis');}});
  const job=await pipeline.startRun({profileUrl:'https://www.instagram.com/shop_name/',limit:5,batchId:'cancel-import'});await ready;const cancelled=await pipeline.cancelJob(job.id);assert.equal(signalSeen.aborted,true);assert.equal(cancelled.status,'cancelled');assert.equal(analysisCalls,0);
});
test('cancelling analysis propagates AbortSignal into the fixed command runner and preserves the batch',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'rd-pipeline-cancel-analysis-'));t.after(()=>rm(root,{recursive:true,force:true}));const batchId='cancel-analysis',directory=path.join(root,'workspace','batches',batchId);await mkdir(path.join(directory,'media'),{recursive:true});await writeFile(path.join(directory,'media','source.jpg'),'fixture');
  const batch={id:batchId,status:'review-required',items:[{id:'old',title:'Preserved product'}],sourcePosts:[{id:'ig-ABCDE12',kind:'reel',url:'https://www.instagram.com/reel/ABCDE12/',status:'captured',images:[{filename:'source.jpg'}]}]};const file=path.join(directory,'batch.json');await writeFile(file,JSON.stringify(batch));let entered,signalSeen;const ready=new Promise(resolve=>entered=resolve);
  const pipeline=createPipelineService({root,runner:async(command,args,options)=>{if(args[0]==='login')return {code:0,stderr:'Logged in using ChatGPT'};signalSeen=options.signal;entered();return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}));}});
  const job=await pipeline.startAnalyze({batchId});await ready;const cancelled=await pipeline.cancelJob(job.id);assert.equal(signalSeen.aborted,true);assert.equal(cancelled.status,'cancelled');assert.deepEqual(JSON.parse(await readFile(file,'utf8')),batch);
});
