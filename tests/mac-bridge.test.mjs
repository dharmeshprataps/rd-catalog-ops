import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createMacBridge, loadBridgeSettings, validateBridgeSettings } from '../scripts/mac-tryon-bridge.mjs';
import { createTryonService } from '../scripts/lib/tryon.mjs';
const origin='https://catalog.example';
const secret='this-is-a-private-worker-secret-that-has-at-least-48-characters';
const settings={TRYON_SITE_ORIGIN:origin,TRYON_BRIDGE_SECRET:secret};
const hash=(value)=>createHash('sha256').update(value).digest('hex');
function crc32(bytes){let crc=0xFFFFFFFF;for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^(0xEDB88320&-(crc&1));}return(crc^0xFFFFFFFF)>>>0;}
function chunk(type,data){const name=Buffer.from(type),header=Buffer.alloc(4),crc=Buffer.alloc(4);header.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([name,data])));return Buffer.concat([header,name,data,crc]);}
function png(colour=127){const header=Buffer.alloc(13);header.writeUInt32BE(32);header.writeUInt32BE(32,4);header[8]=8;header[9]=2;const rows=Buffer.alloc(32*97,colour);for(let row=0;row<32;row++)rows[row*97]=0;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);}
const source=png(),output=png(90);
const dataUrl=(bytes=source)=>`data:image/png;base64,${bytes.toString('base64')}`;
function claim(fields={}){return {id:randomUUID(),claimToken:randomUUID(),requestId:randomUUID(),shopSlug:'seller-shop',product:{id:randomUUID(),title:'Confirmed garment',description:'A full-length dress',colour:'Pink',category:'Dress',work:'Printed',fabric:'Cotton'},photo:{dataUrl:dataUrl(),fileName:'../../never-used'},garment:{dataUrl:dataUrl(),fileName:'/etc/never-used'},...fields};}
async function fixture(t,{job=claim(),createStatus='completed',getStatus,configEnabled=true,proof=true,completeFailures=0,progressCancelled=false,serviceOverrides={},fetchOverride,sharedRoot}={}){
  const root=sharedRoot??await mkdtemp(path.join(tmpdir(),'rd-mac-bridge-'));if(!sharedRoot)t.after(()=>rm(root,{recursive:true,force:true}));
  const calls=[],creates=[],removes=[],locals=new Map();let failures=completeFailures;
  const service={
    async config(){return {enabled:configEnabled,provider:'chatgpt',model:'gpt-image-2',message:'Ready'};},
    async create(body){creates.push(body);const id=hash(body.requestId.toLowerCase()).slice(0,32);locals.set(id,{id,status:createStatus});const directory=path.join(root,'workspace','tryon',id);await mkdir(directory,{recursive:true});await writeFile(path.join(directory,'job.json'),JSON.stringify({id,provider:'chatgpt',status:'completed',...proof?{nativeProof:{tool:'image_generation',sha256:hash(output)}}:{}}));return {id,status:createStatus};},
    async get(id){const local=locals.get(id);if(!local)throw new Error('not found');return {...local,status:typeof getStatus==='function'?getStatus(id):getStatus??local.status};},
    async media(){return {data:output,contentType:'image/png'};},
    async remove(id){removes.push(id);locals.delete(id);await rm(path.join(root,'workspace','tryon',id),{recursive:true,force:true});return {deleted:true};},
    ...serviceOverrides,
  };
  const fetcher=async(url,options)=>{
    const endpoint=new URL(url).pathname.replace('/api/platform/tryon/bridge/','');const body=JSON.parse(options.body);calls.push({url,options,endpoint,body});
    if(fetchOverride){const result=await fetchOverride({url,options,endpoint,body,calls});if(result!==undefined)return result;}
    if(endpoint==='heartbeat')return Response.json({ok:true});
    if(endpoint==='claim')return Response.json({job});
    if(endpoint.endsWith('/progress'))return Response.json({cancelled:typeof progressCancelled==='function'?progressCancelled({creates,calls}):progressCancelled});
    if(endpoint.endsWith('/complete')){if(failures-->0)throw new Error(`sensitive ${secret}`);return Response.json({ok:true});}
    if(endpoint.endsWith('/fail'))return Response.json({ok:true});
    throw new Error('Unexpected request');
  };
  const options={root,settings,fetch:fetcher,service,wait:async()=>{},pollMs:0,heartbeatMs:1000};
  const bridge=createMacBridge(options);
  const receiptFile=job?path.join(root,'workspace','mac-bridge',hash(origin).slice(0,16),'receipts',`${job.id}.json`):null;
  const receipt=()=>readFile(receiptFile,'utf8').then(JSON.parse);
  return {root,job,calls,creates,removes,service,fetcher,options,bridge,receiptFile,receipt,locals};
}

test('requires an explicit public HTTPS origin and private secret; unsupported origins never fetch',()=>{
  assert.equal(validateBridgeSettings(settings).origin,origin);
  for(const value of ['http://catalog.example','https://localhost','https://127.0.0.1','https://[::1]','https://catalog.example/path','https://catalog.example?secret=x','https://user:pass@catalog.example','https://catalog.example:444','https://catalog.example/#frag'])assert.throws(()=>createMacBridge({settings:{...settings,TRYON_SITE_ORIGIN:value}}));
  for(const value of [undefined,'','short','x'.repeat(47),'x'.repeat(257),'a secret with spaces that should not be used'.repeat(2)])assert.throws(()=>createMacBridge({settings:{...settings,TRYON_BRIDGE_SECRET:value}}));
});

test('private settings parsing supports quoted values and environment overrides without logging',async(t)=>{
  const root=await mkdtemp(path.join(tmpdir(),'rd-bridge-env-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(path.join(root,'.env.bridge'),`TRYON_SITE_ORIGIN="${origin}"\nTRYON_BRIDGE_SECRET='${secret}'\nCODEX_BIN=custom-codex # local executable\n`,{mode:0o600});
  const loaded=await loadBridgeSettings(root,'.env.bridge',{CODEX_BIN:'env-codex'});assert.equal(loaded.TRYON_BRIDGE_SECRET,secret);assert.equal(loaded.CODEX_BIN,'env-codex');assert.equal(validateBridgeSettings(loaded).origin,origin);
  assert.deepEqual(await loadBridgeSettings(root,'missing',{}),{});
});

test('--check behavior only checks local capability and never claims or generates',async(t)=>{
  const f=await fixture(t);const result=await f.bridge.check();assert.equal(result.enabled,true);assert.equal(f.calls.length,0);assert.equal(f.creates.length,0);
  const offline=await fixture(t,{configEnabled:false});assert.equal((await offline.bridge.runOnce()).status,'unavailable');assert.equal(offline.calls.some((call)=>call.endpoint==='claim'),false);assert.equal(offline.creates.length,0);
});

test('outbound worker posts only to fixed origin with bearer, JSON and no redirects or browser cookies',async(t)=>{
  const f=await fixture(t);assert.equal((await f.bridge.runOnce()).status,'completed');assert.equal(f.creates.length,1);
  for(const call of f.calls){assert.equal(new URL(call.url).origin,origin);assert.equal(call.options.method,'POST');assert.equal(call.options.redirect,'error');assert.equal(call.options.credentials,'omit');assert.equal(call.options.headers.authorization,`Bearer ${secret}`);assert.equal(call.options.headers['content-type'],'application/json');assert.equal(call.url.includes(secret),false);}
  assert.equal(f.creates[0].consent,true);assert.equal(f.creates[0].requestId,f.job.requestId);assert.match(f.creates[0].batchId,/^bridge-[a-f0-9]{32}$/);assert.equal(f.creates[0].itemSlug,`product-${f.job.product.id}`);
  const complete=f.calls.find((call)=>call.endpoint.endsWith('/complete'));assert.equal(complete.body.proof.tool,'image_generation');assert.equal(complete.body.proof.sha256,hash(output));assert.equal(complete.body.result.dataUrl,dataUrl(output));
  assert.equal((await f.receipt()).phase,'completed');assert.equal((await stat(f.receiptFile)).mode&0o777,0o600);assert.equal((await readFile(f.receiptFile,'utf8')).includes('data:image'),false);assert.equal((await readFile(f.receiptFile,'utf8')).includes(secret),false);
  assert.deepEqual(await readdir(path.join(f.root,'workspace','batches')),[]);
});

test('durable receipt exists before account call and duplicate remote claims never regenerate',async(t)=>{
  const f=await fixture(t);const original=f.service.create;
  f.service.create=async(body)=>{const receipt=await f.receipt();assert.equal(receipt.phase,'fenced');assert.equal(receipt.localJobId,hash(body.requestId).slice(0,32));return original(body);};
  assert.equal((await f.bridge.runOnce()).status,'completed');assert.equal((await f.bridge.runOnce()).status,'completed');assert.equal(f.creates.length,1);assert.equal(f.calls.filter((call)=>call.endpoint.endsWith('/complete')).length,1);
});

test('uncertain or interrupted receipts never call create again, including after process recreation',async(t)=>{
  let rejectFailure=true;
  const f=await fixture(t,{serviceOverrides:{async create(){throw new Error('uncertain account submission');}},fetchOverride:({endpoint})=>{if(endpoint.endsWith('/fail')&&rejectFailure)throw new Error('network interrupted');}});
  assert.equal((await f.bridge.runOnce()).status,'failed-pending');assert.equal((await f.receipt()).phase,'failed-pending');
  let extraCreates=0;rejectFailure=false;
  const second=createMacBridge({...f.options,service:{...f.service,async create(){extraCreates++;throw new Error('must not create');}}});
  assert.equal((await second.runOnce()).status,'failed');assert.equal(extraCreates,0);assert.equal(f.calls.filter((call)=>call.endpoint==='claim').length,1);
});

test('interrupted running receipt fails safely instead of resubmitting to account service',async(t)=>{
  const f=await fixture(t);const localId=hash(f.job.requestId).slice(0,32);await mkdir(path.dirname(f.receiptFile),{recursive:true});
  await writeFile(f.receiptFile,JSON.stringify({version:1,id:f.job.id,origin,requestId:f.job.requestId,claimToken:f.job.claimToken,localJobId:localId,batchId:`bridge-${f.job.id.replaceAll('-','')}`,phase:'running'}));
  f.locals.set(localId,{id:localId,status:'processing'});
  assert.equal((await f.bridge.runOnce()).status,'failed');assert.equal(f.creates.length,0);assert.equal(f.removes.includes(localId),true);assert.equal(f.calls.some((call)=>call.endpoint==='claim'),false);
});

test('upload retries reuse one verified result and never regenerate, including later resume',async(t)=>{
  const f=await fixture(t,{completeFailures:3});
  assert.equal((await f.bridge.runOnce()).status,'upload-pending');assert.equal(f.creates.length,1);assert.equal((await f.receipt()).phase,'upload-pending');
  const resumed=createMacBridge(f.options);assert.equal((await resumed.runOnce()).status,'completed');assert.equal(f.creates.length,1);assert.equal(f.calls.filter((call)=>call.endpoint.endsWith('/complete')).length,4);assert.equal(f.calls.filter((call)=>call.endpoint==='claim').length,1);
});

test('remote cancellation removes local inputs/result and stops an active local worker',async(t)=>{
  const f=await fixture(t,{createStatus:'processing',progressCancelled:({creates})=>creates.length>0});
  assert.equal((await f.bridge.runOnce()).status,'cancelled');assert.equal(f.creates.length,1);assert.equal(f.removes.length,1);assert.equal(f.calls.some((call)=>call.endpoint.endsWith('/complete')),false);assert.equal((await f.receipt()).phase,'cancelled');
  const before=await fixture(t,{progressCancelled:true});assert.equal((await before.bridge.runOnce()).status,'cancelled');assert.equal(before.creates.length,0);
});

test('missing or tampered native proof and oversized output are never uploaded',async(t)=>{
  for(const options of [{proof:false},{serviceOverrides:{async media(){return {data:source,contentType:'image/png'};}}},{serviceOverrides:{async media(){return {data:Buffer.alloc(12*1024*1024+1),contentType:'image/png'};}}}]){
    const f=await fixture(t,options);assert.equal((await f.bridge.runOnce()).status,'failed');assert.equal(f.calls.some((call)=>call.endpoint.endsWith('/complete')),false);assert.equal(f.creates.length,1);
  }
});

test('claim identifiers, actual image signatures and input byte caps are validated before account use',async(t)=>{
  for(const job of [claim({id:'../../etc/passwd'}),claim({requestId:'bad-id'}),claim({product:{id:'../not-a-product'}}),claim({photo:{dataUrl:'data:image/png;base64,AAAA'}}),claim({garment:{dataUrl:'data:image/png;base64,'+'A'.repeat(12*1024*1024)}})]){
    const f=await fixture(t,{job});await assert.rejects(f.bridge.runOnce());assert.equal(f.creates.length,0);
  }
});

test('claim response streaming is bounded before parsing even with an understated length',async(t)=>{
  let cancelled=false;
  const f=await fixture(t,{fetchOverride:({endpoint})=>endpoint==='claim'?new Response(new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(1024*1024));},cancel(){cancelled=true;}}),{headers:{'content-type':'application/json','content-length':'1'}}):undefined});
  await assert.rejects(f.bridge.runOnce(),/too large/);assert.equal(cancelled,true);assert.equal(f.creates.length,0);
});

test('single-worker file lock prevents concurrent instances from claiming or generating',async(t)=>{
  let unblock,entered;const ready=new Promise((resolve)=>{entered=resolve;});const block=new Promise((resolve)=>{unblock=resolve;});
  const f=await fixture(t,{serviceOverrides:{async config(){entered();await block;return {enabled:false};}}});
  const first=f.bridge.runOnce();await ready;
  const second=createMacBridge(f.options);await assert.rejects(second.runOnce(),/already active/);assert.equal(f.creates.length,0);unblock();await first;
});

test('real local service integration accepts only native tool event/artifact proof, with mocked execution',async(t)=>{
  const f=await fixture(t);let accountCalls=0;
  const service=createTryonService({root:f.root,getBatch:async(id)=>JSON.parse(await readFile(path.join(f.root,'workspace','batches',id,'batch.json'),'utf8')),runner:async(command,args,options)=>{
    if(args[0]==='login')return {code:0,stderr:'Logged in using ChatGPT'};
    if(args[0]==='features')return {code:0,stdout:'image_generation stable true\n'};
    accountCalls++;const imagePath=path.join(options.cwd,'output','preview.png');await writeFile(imagePath,output);await writeFile(args[args.indexOf('--output-last-message')+1],JSON.stringify({status:'completed',imagePath,tool:'image_generation'}));return {code:0,events:[{type:'item.completed',item:{type:'image_generation',status:'completed',id:'native-event',saved_path:imagePath,result:'image'}}]};
  }});
  const bridge=createMacBridge({...f.options,service,wait:async()=>new Promise((resolve)=>setImmediate(resolve))});
  assert.equal((await bridge.runOnce()).status,'completed');assert.equal(accountCalls,1);assert.equal(f.calls.filter((call)=>call.endpoint.endsWith('/complete')).length,1);
});

test('failed local deletion persists cleanup-pending and resumes the intended terminal state without regenerating',async(t)=>{
  for(const target of ['completed','cancelled','failed']){
    const f=await fixture(t,{proof:target!=='failed',progressCancelled:target==='cancelled'?({creates})=>creates.length>0:false});
    const originalRemove=f.service.remove;let removalAttempts=0,unexpectedCreates=0;
    f.service.remove=async(id)=>{if(++removalAttempts===1)throw new Error('Temporary local deletion failure.');return originalRemove(id);};
    const first=await f.bridge.runOnce();assert.equal(first.status,'cleanup-pending',target);
    const pending=await f.receipt();assert.equal(pending.phase,'cleanup-pending');assert.equal(pending.targetTerminalPhase,target);assert.equal(f.creates.length,1);assert.equal(removalAttempts,1);
    const directory=path.join(f.root,'workspace','tryon',pending.localJobId);assert.equal((await stat(directory)).isDirectory(),true);assert.equal((await stat(path.join(f.root,'workspace','batches',pending.batchId))).isDirectory(),true);
    const claimsBefore=f.calls.filter(call=>call.endpoint==='claim').length,uploadsBefore=f.calls.filter(call=>call.endpoint.endsWith('/complete')).length;
    const resumed=createMacBridge({...f.options,service:{...f.service,async create(){unexpectedCreates++;throw new Error('Cleanup cannot authorize account usage.');}}});
    assert.equal((await resumed.runOnce()).status,target);assert.equal(unexpectedCreates,0);assert.equal(f.creates.length,1);assert.equal(removalAttempts,2);
    const final=await f.receipt();assert.equal(final.phase,target);assert.equal(Object.hasOwn(final,'targetTerminalPhase'),false);
    assert.equal(f.calls.filter(call=>call.endpoint==='claim').length,claimsBefore);assert.equal(f.calls.filter(call=>call.endpoint.endsWith('/complete')).length,uploadsBefore);
    await assert.rejects(stat(directory),{code:'ENOENT'});await assert.rejects(stat(path.join(f.root,'workspace','batches',pending.batchId)),{code:'ENOENT'});
  }
});

test('pending local cleanup retries while the hosted site is offline and never uploads the result again',async(t)=>{
  const f=await fixture(t);const originalRemove=f.service.remove;let removalAttempts=0;
  f.service.remove=async(id)=>{if(++removalAttempts===1)throw new Error('Temporary deletion failure.');return originalRemove(id);};
  assert.equal((await f.bridge.runOnce()).status,'cleanup-pending');const requestsBefore=f.calls.length;
  const resumed=createMacBridge({...f.options,fetch:async()=>{throw new Error('The site is offline.');}});
  assert.equal((await resumed.runOnce()).status,'completed');assert.equal((await f.receipt()).phase,'completed');assert.equal(removalAttempts,2);assert.equal(f.creates.length,1);assert.equal(f.calls.length,requestsBefore);
});

test('cancellation before account submission treats a confirmed absent local job as already clean',async(t)=>{
  const f=await fixture(t,{progressCancelled:true,serviceOverrides:{async remove(){throw Object.assign(new Error('No local job exists.'),{statusCode:404});}}});
  assert.equal((await f.bridge.runOnce()).status,'cancelled');assert.equal(f.creates.length,0);assert.equal((await f.receipt()).phase,'cancelled');assert.deepEqual(await readdir(path.join(f.root,'workspace','batches')),[]);
});

test('idle worker sweeps local retention once per minute, including while its account is unavailable',async(t)=>{
  let time=0,sweeps=0;
  const f=await fixture(t,{job:null,serviceOverrides:{async cleanup(){sweeps++;}}});
  const bridge=createMacBridge({...f.options,now:()=>time});
  assert.equal((await bridge.runOnce()).status,'idle');assert.equal(sweeps,1);
  time=59000;assert.equal((await bridge.runOnce()).status,'idle');assert.equal(sweeps,1);
  time=60000;assert.equal((await bridge.runOnce()).status,'idle');assert.equal(sweeps,2);assert.equal(f.creates.length,0);
  f.service.config=async()=>({enabled:false});time=120000;assert.equal((await bridge.runOnce()).status,'unavailable');assert.equal(sweeps,3);
  const checked=await bridge.check();assert.equal(checked.enabled,false);assert.equal(sweeps,3);
});

test('local retention sweep runs before an unreachable hosted heartbeat',async(t)=>{
  let sweeps=0;
  const f=await fixture(t,{job:null,serviceOverrides:{async cleanup(){sweeps++;}}});
  const bridge=createMacBridge({...f.options,fetch:async()=>{throw new Error('The site is offline.');}});
  await assert.rejects(bridge.runOnce(),/could not be reached/);assert.equal(sweeps,1);assert.equal(f.creates.length,0);
});
