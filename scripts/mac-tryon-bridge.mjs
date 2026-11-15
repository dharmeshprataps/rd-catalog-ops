#!/usr/bin/env node
/** Outbound-only single-worker bridge to an explicitly configured hosted catalogue. */
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTryonService, inspectImage } from './lib/tryon.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const LOCAL_ID = /^[a-f0-9]{32}$/;
const TERMINAL = new Set(['completed','cancelled','failed']);
const INPUT_LIMIT = 8 * 1024 * 1024;
const OUTPUT_LIMIT = 12 * 1024 * 1024;
const CLAIM_LIMIT = 2 * Math.ceil(INPUT_LIMIT / 3) * 4 + 64 * 1024;
const EXT = {'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp'};
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const error = (message) => new Error(message);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve,ms));

export function validateBridgeSettings(settings) {
  let url;
  try { url = new URL(settings.TRYON_SITE_ORIGIN); } catch { throw error('Set TRYON_SITE_ORIGIN to the published site’s HTTPS origin.'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.port || host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[') || !host.includes('.')) throw error('TRYON_SITE_ORIGIN must be a public HTTPS origin without a path, credentials or custom port.');
  const secret = settings.TRYON_BRIDGE_SECRET;
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{48,256}$/.test(secret)) throw error('Set a private TRYON_BRIDGE_SECRET of 48–256 letters, digits, hyphens or underscores.');
  return {origin:url.origin,secret,codexBin:settings.CODEX_BIN || 'codex'};
}

/** Reads only the explicit local file, with environment overrides. Values are never logged. */
export async function loadBridgeSettings(root,filename = '.env.bridge',environment = process.env) {
  const settings = {...environment};
  let text;
  try { text = await readFile(path.resolve(root,filename),'utf8'); }
  catch (cause) { if (cause.code === 'ENOENT') return settings; throw error('The private bridge settings could not be read.'); }
  if (text.length > 32*1024) throw error('The bridge settings file is too large.');
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1,-1);
    else value = value.replace(/\s+#.*$/,'');
    if (!settings[match[1]]) settings[match[1]] = value;
  }
  return settings;
}
async function readBoundedJson(response,maxBytes) {
  const length = response.headers?.get?.('content-length');
  if (length && Number(length) > maxBytes) throw error('The hosted worker response was too large.');
  let bytes;
  if (response.body?.getReader) {
    const reader = response.body.getReader(); const chunks=[]; let size=0;
    try {
      while (true) { const {done,value}=await reader.read(); if(done)break; size+=value.byteLength; if(size>maxBytes){await reader.cancel();throw error('The hosted worker response was too large.');} chunks.push(Buffer.from(value)); }
    } finally {reader.releaseLock();}
    bytes=Buffer.concat(chunks,size);
  } else {
    bytes=Buffer.from(await response.text()); if(bytes.length>maxBytes)throw error('The hosted worker response was too large.');
  }
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw error('The hosted worker returned an invalid response.'); }
}
function imageData(value,limit=INPUT_LIMIT) {
  if(typeof value !== 'string' || value.length>Math.ceil(limit/3)*4+100)throw error('A bridge image exceeds its allowed size.');
  const match=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if(!match || match[2].length%4)throw error('The bridge image encoding is invalid.');
  const bytes=Buffer.from(match[2],'base64');
  if(bytes.toString('base64')!==match[2])throw error('The bridge image encoding is invalid.');
  const image=inspectImage(bytes,match[1],limit);return {bytes,...image};
}
function validateClaim(job) {
  if(!job || !UUID.test(job.id||'') || !UUID.test(job.claimToken||'') || !UUID.test(job.requestId||'') || !UUID.test(job.product?.id||'') || !/^[a-z0-9-]{3,64}$/.test(job.shopSlug||''))throw error('The hosted job identifiers are invalid.');
  for(const key of ['title','description','colour','category','work','fabric']) {
    const value=job.product[key];if(value!==undefined && (typeof value!=='string'||value.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)))throw error('The hosted garment facts are invalid.');
  }
  return {photo:imageData(job.photo?.dataUrl),garment:imageData(job.garment?.dataUrl)};
}
async function writePrivateJson(filename,value,{exclusive=false}={}) {
  const target=exclusive?filename:`${filename}.${randomUUID()}.tmp`;
  const file=await open(target,exclusive?'wx':'w',0o600);
  try {await file.writeFile(JSON.stringify(value));await file.sync();}finally{await file.close();}
  if(!exclusive)await rename(target,filename);
}

export function createMacBridge({root=process.cwd(),settings,fetch:fetcher=globalThis.fetch,service:injectedService,now=Date.now,wait=sleep,pollMs=5000,heartbeatMs=10000,uploadAttempts=3}={}) {
  const config=validateBridgeSettings(settings??{});
  if(typeof fetcher!=='function')throw error('The bridge requires HTTPS fetch support.');
  const bridgeRoot=path.join(root,'workspace','mac-bridge');
  const store=path.join(bridgeRoot,hash(config.origin).slice(0,16));
  const receipts=path.join(store,'receipts');
  const batches=path.join(root,'workspace','batches');
  const service=injectedService??createTryonService({root,codexBin:config.codexBin,getBatch:async(id)=>{
    if(!/^bridge-[a-f0-9]{32}$/.test(id))throw error('Invalid bridge catalogue.');
    return JSON.parse(await readFile(path.join(batches,id,'batch.json'),'utf8'));
  }});
  let stopping=false,busy=false,heartbeatBusy=false,activeLocalId,lastCleanupAt;
  const receiptPath=(id)=>{if(!UUID.test(id||''))throw error('Invalid bridge receipt.');return path.join(receipts,`${id.toLowerCase()}.json`);};
  const stamp=()=>new Date(now()).toISOString();
  const initialize=async()=>{await mkdir(receipts,{recursive:true,mode:0o700});await chmod(bridgeRoot,0o700);await chmod(store,0o700);await chmod(receipts,0o700);};
  const remote=async(endpoint,data={},maxBytes=64*1024)=>{
    // The only network destination is the configured origin. No claim-supplied URL is fetched.
    let response;
    try{response=await fetcher(`${config.origin}/api/platform/tryon/bridge/${endpoint}`,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(15000),headers:{authorization:`Bearer ${config.secret}`,'content-type':'application/json'},body:JSON.stringify(data)});}catch{throw error('The hosted catalogue could not be reached.');}
    const result=await readBoundedJson(response,maxBytes);
    if(!response.ok && !(response.status===409&&result?.cancelled===true))throw error('The hosted catalogue rejected the worker request.');
    return result;
  };
  const save=async(receipt)=>{receipt.updatedAt=stamp();await writePrivateJson(receiptPath(receipt.id),receipt);};
  const load=async(id)=>{
    const filename=receiptPath(id);if((await stat(filename)).size>16*1024)throw error('Invalid bridge receipt.');
    const receipt=JSON.parse(await readFile(filename,'utf8'));
    if(receipt.id!==id||receipt.origin!==config.origin||!UUID.test(receipt.requestId||'')||!UUID.test(receipt.claimToken||'')||!LOCAL_ID.test(receipt.localJobId||'')||receipt.localJobId!==hash(receipt.requestId.toLowerCase()).slice(0,32)||!/^bridge-[a-f0-9]{32}$/.test(receipt.batchId||''))throw error('Invalid bridge receipt.');
    if(receipt.phase==='cleanup-pending'&&!TERMINAL.has(receipt.targetTerminalPhase))throw error('Invalid pending cleanup receipt.');
    return receipt;
  };
  const sweepLocal=async()=>{
    const time=now();
    if(typeof service.cleanup!=='function'||(lastCleanupAt!==undefined&&time-lastCleanupAt<60000))return;
    lastCleanupAt=time;await service.cleanup();
  };
  const removeLocal=async(receipt)=>{
    try{await service.remove(receipt.localJobId);}catch(cause){
      // Cancellation before create has no local job. A real deletion failure
      // keeps the durable cleanup receipt, even when the remote job is finished.
      if(cause.statusCode!==404)throw cause;
      try{await stat(path.join(root,'workspace','tryon',receipt.localJobId));throw cause;}catch(missing){if(missing.code!=='ENOENT')throw missing;}
    }
    await rm(path.join(batches,receipt.batchId),{recursive:true,force:true});
  };
  const notifyFailure=async(receipt)=>{
    receipt.phase='failed-pending';delete receipt.targetTerminalPhase;await save(receipt);
    try{await remote(`jobs/${receipt.id}/fail`,{claimToken:receipt.claimToken,error:'The local worker was interrupted or could not produce a verified native preview. No automatic generation retry was made.'});receipt.phase='failed';await save(receipt);}catch{/* Keep the receipt for reporting failure later, never for regenerating. */}
    return {status:receipt.phase};
  };
  const finishCleanup=async(receipt)=>{
    try{await removeLocal(receipt);}catch{return {status:'cleanup-pending'};}
    const phase=receipt.targetTerminalPhase;
    if(phase==='failed')return notifyFailure(receipt);
    receipt.phase=phase;delete receipt.targetTerminalPhase;await save(receipt);return {status:phase};
  };
  const terminal=async(receipt,phase)=>{
    // Save the intended terminal state before deleting anything. A restart can
    // resume only this cleanup, without another account call or result upload.
    if(receipt.phase!=='cleanup-pending'){
      receipt.phase='cleanup-pending';receipt.targetTerminalPhase=phase;await save(receipt);
    }
    return finishCleanup(receipt);
  };
  const progress=async(receipt)=>remote(`jobs/${receipt.id}/progress`,{claimToken:receipt.claimToken});
  const failRemote=async(receipt)=>terminal(receipt,'failed');
  const verifiedOutput=async(receipt)=>{
    const filename=path.join(root,'workspace','tryon',receipt.localJobId,'job.json');
    if((await stat(filename)).size>64*1024)throw error('The local proof is invalid.');
    const job=JSON.parse(await readFile(filename,'utf8'));
    if(job.id!==receipt.localJobId||job.provider!=='chatgpt'||job.status!=='completed'||job.nativeProof?.tool!=='image_generation'||!/^[a-f0-9]{64}$/.test(job.nativeProof?.sha256||''))throw error('A verified native generation proof is required.');
    const result=await service.media(receipt.localJobId);
    if(!Buffer.isBuffer(result.data)||result.data.length>OUTPUT_LIMIT)throw error('The verified result is too large.');
    inspectImage(result.data,result.contentType,OUTPUT_LIMIT);
    if(hash(result.data)!==job.nativeProof.sha256)throw error('The result does not match its native generation proof.');
    return {result:{dataUrl:`data:${result.contentType};base64,${result.data.toString('base64')}`},proof:{tool:'image_generation',sha256:job.nativeProof.sha256}};
  };
  const uploadOutput=async(receipt)=>{
    let output;
    try{output=await verifiedOutput(receipt);}catch{return failRemote(receipt);}
    receipt.phase='upload-pending';await save(receipt);
    for(let attempt=0;attempt<uploadAttempts&&!stopping;attempt++){
      try{
        const state=await progress(receipt);
        if(state.cancelled)return terminal(receipt,'cancelled');
        const result=await remote(`jobs/${receipt.id}/complete`,{claimToken:receipt.claimToken,...output});
        return terminal(receipt,result.cancelled?'cancelled':'completed');
      }catch{if(attempt+1<uploadAttempts)await wait(Math.min(1000*2**attempt,5000));}
    }
    return {status:'upload-pending'};
  };
  const resume=async(receipt)=>{
    if(TERMINAL.has(receipt.phase))return {status:receipt.phase};
    if(receipt.phase==='cleanup-pending')return finishCleanup(receipt);
    if(receipt.phase==='failed-pending')return failRemote(receipt);
    const state=await progress(receipt);
    if(state.cancelled)return terminal(receipt,'cancelled');
    let local;try{local=await service.get(receipt.localJobId);}catch{return failRemote(receipt);}
    if(local.status==='completed')return uploadOutput(receipt);
    // Even a receipt written just before create is final: interruption never authorizes a second account call.
    return failRemote(receipt);
  };
  const heartbeat=async(availableOverride)=>{
    if(heartbeatBusy)return;heartbeatBusy=true;
    try{const capability=await service.config();const available=availableOverride??(!stopping&&capability.enabled===true);await remote('heartbeat',{available,reason:available?'Native ChatGPT image generation is ready.':'The Mac worker or its native image tool is unavailable.'});return capability;}finally{heartbeatBusy=false;}
  };
  const withLock=async(operation)=>{
    await initialize();const filename=path.join(bridgeRoot,'worker.lock');let file;
    try{file=await open(filename,'wx',0o600);}catch(cause){
      if(cause.code!=='EEXIST')throw cause;
      let old;try{old=JSON.parse(await readFile(filename,'utf8'));}catch{throw error('The Mac bridge is already locked; review its local worker receipt.');}
      if(!Number.isSafeInteger(old.pid)||old.pid<1)throw error('The Mac bridge has an invalid lock.');
      let alive=true;try{process.kill(old.pid,0);}catch(cause){if(cause.code==='ESRCH')alive=false;}
      if(alive)throw error('Another Mac bridge worker is already active.');
      await rm(filename);file=await open(filename,'wx',0o600);
    }
    const token=randomUUID();await file.writeFile(JSON.stringify({pid:process.pid,token}));await file.sync();await file.close();
    try{return await operation();}finally{try{const lock=JSON.parse(await readFile(filename,'utf8'));if(lock.token===token)await rm(filename);}catch{/* A replaced lock is never removed. */}}
  };
  const processClaim=async(job)=>{
    const decoded=validateClaim(job);
    const existing=await load(job.id).catch((cause)=>{if(cause.code==='ENOENT')return null;throw cause;});
    if(existing){if(existing.requestId!==job.requestId||existing.claimToken!==job.claimToken)throw error('A hosted job changed its immutable claim.');return resume(existing);}
    const batchId=`bridge-${job.id.toLowerCase().replaceAll('-','')}`;
    const localJobId=hash(job.requestId.toLowerCase()).slice(0,32);
    const receipt={version:1,id:job.id,origin:config.origin,requestId:job.requestId,claimToken:job.claimToken,localJobId,batchId,phase:'fenced',createdAt:stamp(),updatedAt:stamp()};
    // fsync the exclusive receipt before touching the account-backed service.
    await writePrivateJson(receiptPath(job.id),receipt,{exclusive:true});
    const directory=path.join(batches,batchId,'media');
    await mkdir(directory,{recursive:true,mode:0o700});await chmod(path.dirname(directory),0o700);await chmod(directory,0o700);
    const reference=`reference${EXT[decoded.garment.type]}`;
    await writeFile(path.join(directory,reference),decoded.garment.bytes,{mode:0o600});
    const fact=(value)=>value?{status:'seller-confirmed',value}:undefined;
    const batch={id:batchId,items:[{slug:`product-${job.product.id.toLowerCase()}`,title:job.product.title||'',media:[{kind:'source-photo',filename:reference}],facts:{...Object.fromEntries(['colour','fabric','work'].filter((key)=>job.product[key]).map((key)=>[key,fact(job.product[key])])),...job.product.description?{silhouette:fact(job.product.description)}:{}},design:{category:job.product.category||'',silhouette:job.product.description||'',embroidery:job.product.work||'',uncertainties:[]},tryOn:{eligible:true,sourceFilename:reference}}]};
    await writePrivateJson(path.join(batches,batchId,'batch.json'),batch);
    let created;
    try{
      const state=await progress(receipt);if(state.cancelled)return terminal(receipt,'cancelled');
      if(stopping)return failRemote(receipt);
      activeLocalId=localJobId;
      created=await service.create({batchId,itemSlug:batch.items[0].slug,personImage:job.photo.dataUrl,consent:true,requestId:job.requestId});
      if(created.id!==localJobId)throw error('The local worker returned an unexpected request id.');
      receipt.phase='running';await save(receipt);
      for(;;){
        if(stopping)return failRemote(receipt);
        const state=await progress(receipt);if(state.cancelled)return terminal(receipt,'cancelled');
        const local=await service.get(localJobId);
        if(local.status==='completed')return uploadOutput(receipt);
        if(!['queued','processing','running','submitting'].includes(local.status))return failRemote(receipt);
        await wait(pollMs);
      }
    }catch{return failRemote(receipt);}finally{activeLocalId=undefined;}
  };
  const runOnce=async()=>{
    if(busy)throw error('This bridge already has an active operation.');busy=true;
    try{return await withLock(async()=>{
      await sweepLocal();
      // Finish pending local deletion even when the hosted site is unreachable.
      // Resolve any other old receipt before claiming another job.
      let pending;
      for(const entry of (await readdir(receipts)).sort()){
        if(!/^[a-f0-9-]{36}\.json$/i.test(entry))continue;
        const receipt=await load(entry.slice(0,-5));
        if(!TERMINAL.has(receipt.phase)){pending=receipt;break;}
      }
      if(pending?.phase==='cleanup-pending')return resume(pending);
      const capability=await heartbeat();
      if(pending)return resume(pending);
      if(stopping||capability?.enabled!==true)return {status:'unavailable'};
      const {job}=await remote('claim',{},CLAIM_LIMIT);
      if(!job)return {status:'idle'};
      const timer=setInterval(()=>heartbeat().catch(()=>{}),heartbeatMs);timer.unref?.();
      try{return await processClaim(job);}finally{clearInterval(timer);}
    });}finally{busy=false;}
  };
  return {
    async check(){const result=await service.config();return {enabled:result.enabled===true,provider:result.provider,model:result.model,message:result.message};},
    runOnce,
    async run(){while(!stopping){try{await runOnce();}catch{/* Remain offline on connection or configuration failure; no generation retry. */}if(!stopping)await wait(heartbeatMs);}await heartbeat(false).catch(()=>{});},
    async stop(){stopping=true;if(activeLocalId)await service.remove(activeLocalId).catch(()=>{});},
  };
}

export async function main(argv=process.argv.slice(2),{root=process.cwd(),environment=process.env,log=console.log}={}) {
  let filename='.env.bridge',mode='run';
  for(let i=0;i<argv.length;i++){
    if(argv[i]==='--config'&&argv[i+1])filename=argv[++i];
    else if(argv[i]==='--check')mode='check';
    else if(argv[i]==='--once')mode='once';
    else throw error('Use --check, --once, or --config <private-file>.');
  }
  const settings=await loadBridgeSettings(root,filename,environment);
  const bridge=createMacBridge({root,settings});
  if(mode==='check'){const status=await bridge.check();log(JSON.stringify(status));return status;}
  const stop=()=>{bridge.stop().catch(()=>{});};process.once('SIGTERM',stop);process.once('SIGINT',stop);
  try{if(mode==='once'){const result=await bridge.runOnce();log(JSON.stringify(result));return result;}log('The private Mac try-on worker is running.');await bridge.run();}
  finally{process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop);}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  main().catch(()=>{console.error('The private Mac try-on bridge could not continue. Check its private settings, account readiness and hosted connection.');process.exitCode=1;});
}
