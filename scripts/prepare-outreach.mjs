#!/usr/bin/env node
/** Register an outreach prospect and prepare its catalogue. Optionally send its ready draft to one named shop. */
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, open, rename } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadBridgeSettings, validateBridgeSettings } from './mac-tryon-bridge.mjs';
import { PUBLIC_DEMO, introductionDraft, sendIntroductionDM, sendCatalogueDM } from './lib/outreach-dm.mjs';
import { profileHandle } from './lib/instagram.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TOKEN=/^[a-f0-9]{64}$/;
const STATUS=new Set(['preparing','ready','failed','cancelled','revoked']);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const safeError=()=>new Error('Outreach preparation could not finish. Check the private bridge connection and run the same command again; an existing prospect will be reused.');
export function normalizeOutreachProfile(value){
  if(typeof value!=='string'||value.length>500)throw new Error('Use an Instagram handle or profile URL.');
  const input=value.trim(),url=/^@?[A-Za-z0-9._]{1,30}$/.test(input)?`https://www.instagram.com/${input.replace(/^@/,'')}/`:input;
  const handle=profileHandle(url);
  if(['stories','accounts','explore','direct','reels','reel','p','tv'].includes(handle))throw new Error('Use an Instagram profile, rather than an Instagram navigation link.');
  return {handle,url:`https://www.instagram.com/${handle}/`};
}
function validateProspect(p){
  if(!p||!UUID.test(p.id||'')||!TOKEN.test(p.previewToken||'')||p.previewPath!==`/preview/${p.previewToken}`||!STATUS.has(p.status))throw safeError();
  if(p.sellerPath!==undefined&&p.sellerPath!==`/seller/${p.shopSlug}`)throw safeError();
  const profile=normalizeOutreachProfile(p.profileUrl);
  if(profile.handle!==p.profileHandle||p.profileUrl!==profile.url||typeof p.shopSlug!=='string'||!/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(p.shopSlug))throw safeError();
  if(p.job&&(!UUID.test(p.job.id||'')||p.job.limit!==30||!['queued','collecting','analyzing','applying','completed','failed','cancelled'].includes(p.job.status)))throw safeError();
  if(p.status==='ready'&&p.job?.status!=='completed')throw safeError();
  return p;
}
async function jsonResponse(response){
  const reader=response.body?.getReader(),chunks=[];let size=0;
  if(!reader)throw safeError();
  try{for(;;){const{done,value}=await reader.read();if(done)break;size+=value.length;if(size>256*1024){await reader.cancel();throw safeError();}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks,size).toString('utf8'));}catch{throw safeError();}
}
export function createOutreachClient({settings,fetch:fetcher=globalThis.fetch,wait=sleep}={}){
  const config=validateBridgeSettings(settings??{});
  const command=async(endpoint,data)=>{
    const body=JSON.stringify(data);
    for(let attempt=0;attempt<3;attempt++){
      let response;
      try{response=await fetcher(`${config.origin}/api/platform/instagram-imports/bridge/prospects/${endpoint}`,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(30000),headers:{authorization:`Bearer ${config.secret}`,'content-type':'application/json'},body});}catch{if(attempt<2){await wait(1000*(attempt+1));continue;}throw safeError();}
      if(response.status>=500&&attempt<2){await response.body?.cancel().catch(()=>{});await wait(1000*(attempt+1));continue;}
      const value=await jsonResponse(response);
      if(!response.ok){const error=safeError();error.status=response.status;throw error;}
      return value;
    }
    throw safeError();
  };
  const result=p=>{
    validateProspect(p);
    const previewUrl=new URL(p.previewPath,config.origin).href;
    return {prospect:p,previewUrl,sellerUrl:new URL(`/seller/${p.shopSlug}`,config.origin).href,...(p.status==='ready'?{outreachDraft:`Hi! We prepared a sample catalogue from your public Instagram posts so you can see how your collection could look in one browsable link: ${previewUrl}\n\nThis is an independent demo with product details awaiting your confirmation. Would you like us to walk you through it?`}:{})};
  };
  return {
    async prepare(profile,requestId=randomUUID()){
      const canonical=normalizeOutreachProfile(profile);
      if(!UUID.test(requestId))throw safeError();
      const response=await command('prepare',{profileUrl:canonical.url,requestId});
      const output=result(response.prospect);
      if(output.prospect.profileHandle!==canonical.handle)throw safeError();
      return {...output,created:response.created===true};
    },
    async list(){const response=await command('list',{});if(!Array.isArray(response.prospects)||response.prospects.length>200)throw safeError();return response.prospects.map(result);},
    async status(id){if(!UUID.test(id||''))throw new Error('Use a valid prospect ID.');return result((await command('status',{prospectId:id})).prospect);}
  };
}
async function saveReceipt(root,origin,result){
  const directory=path.join(root,'workspace','outreach');await mkdir(directory,{recursive:true,mode:0o700});
  const key=createHash('sha256').update(`${origin}:${result.prospect.profileHandle}`).digest('hex').slice(0,24),target=path.join(directory,`${key}.json`),temporary=`${target}.${randomUUID()}.tmp`;
  const fd=await open(temporary,'wx',0o600);try{await fd.writeFile(JSON.stringify({...result,recordedAt:new Date().toISOString()},null,2));await fd.sync();}finally{await fd.close();}await rename(temporary,target);
}
export async function main(argv=process.argv.slice(2),{root=process.cwd(),environment=process.env,log=console.log,fetch,wait=sleep,now=Date.now}={}){
  let profile,mode,id,sellerReplied=false,waiting=false,sendDM=false,minutes=60,json=false,filename='.env.bridge';
  for(let i=0;i<argv.length;i++){
    const arg=argv[i];
    if(['--intro','--list','--status'].includes(arg)){
      if(mode)throw new Error('Choose one outreach action.');
      mode=arg.slice(2);
      if(mode==='status')id=argv[++i];
    }
    else if(arg==='--seller-replied')sellerReplied=true;
    else if(arg==='--send-dm')sendDM=true;
    else if(arg==='--wait')waiting=true;
    else if(arg==='--wait-minutes'&&argv[i+1])minutes=Number(argv[++i]);
    else if(arg==='--json')json=true;
    else if(arg==='--config'&&argv[i+1])filename=argv[++i];
    else if(!arg.startsWith('--')&&!profile)profile=arg;
    else throw new Error('Usage: npm run outreach:intro -- @profile [--send-dm], or outreach:prepare -- @profile --seller-replied [--wait] [--send-dm] [--json], or outreach:list / outreach:status -- PROSPECT_ID');
  }
  mode??='prepare';
  if(mode==='intro'){
    if(waiting || sellerReplied)throw new Error('Use outreach:prepare after a positive reply.');
    const target=normalizeOutreachProfile(profile);
    const result={profileHandle:target.handle,previewUrl:PUBLIC_DEMO,outreachDraft:introductionDraft()};
    if(sendDM)result.dmStatus=await sendIntroductionDM({root,profile:target});
    log(json?JSON.stringify(result,null,2):result.outreachDraft+(result.dmStatus?'\nInstagram DM: '+result.dmStatus:''));
    return result;
  }
  if(mode==='prepare'&&!sellerReplied)throw new Error('Start with outreach:intro. For personalised preparation after a positive reply, add --seller-replied.');
  if(sendDM)waiting=true;
  if(!Number.isSafeInteger(minutes)||minutes<1||minutes>120)throw new Error('Wait between 1 and 120 minutes.');
  if(sendDM && mode!=='prepare')throw new Error('Use --send-dm with a named Instagram profile.');
  if(mode==='prepare')normalizeOutreachProfile(profile);
  const settings=await loadBridgeSettings(root,filename,environment),config=validateBridgeSettings(settings),client=createOutreachClient({settings,fetch,wait});
  if(mode==='list'){const results=await client.list();log(JSON.stringify({prospects:results},null,2));return results;}
  let result=mode==='status'?await client.status(id):await client.prepare(profile);
  await saveReceipt(root,config.origin,result);
  if(waiting&&result.prospect.status==='preparing'){
    const deadline=now()+minutes*60000;let previous='';
    while(result.prospect.status==='preparing'&&now()<deadline){
      const progress=JSON.stringify({status:result.prospect.job?.status,collected:result.prospect.job?.collected,analyzed:result.prospect.job?.analyzed});
      if(!json&&progress!==previous){log(`@${result.prospect.profileHandle}: ${result.prospect.job?.status||'queued'} — ${result.prospect.job?.collected||0} posts collected, ${result.prospect.job?.analyzed||0} analyzed.`);previous=progress;}
      await wait(10000);result=await client.status(result.prospect.id);await saveReceipt(root,config.origin,result);
    }
  }
  if(sendDM){
    if(result.prospect.status!=='ready')throw new Error('Catalogue is '+result.prospect.status+'. No DM was sent. Check the saved prospect before retrying.');
    if(result.prospect.profileHandle!==normalizeOutreachProfile(profile).handle)throw new Error('Recipient mismatch.');
    result.dmStatus=await sendCatalogueDM({root,result});
  }
  if(json)log(JSON.stringify(result,null,2));
  else{
    log(`@${result.prospect.profileHandle}: ${result.prospect.status}. Prospect ${result.prospect.id}`);
    log(`Preview: ${result.previewUrl}`);
    log('Source: first 30 accessible posts in profile order, including pinned posts. Re-running reuses this prospect.');
    if(result.dmStatus)log('Instagram DM: '+result.dmStatus);
    else if(result.outreachDraft)log(`\nDraft to send manually:\n${result.outreachDraft}`);
    else log('The demo is not ready to send yet. The Mac worker will process queued work; use outreach:status to check it.');
  }
  return result;
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)main().catch(error=>{console.error(error?.status===401?'The private bridge rejected the credential. Check .env.bridge.':error?.status===429?'The outreach queue is full. Check existing prospects and try later.':error?.message||safeError().message);process.exitCode=1;});
