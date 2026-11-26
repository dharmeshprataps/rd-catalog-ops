#!/usr/bin/env node
/** Outbound v2 worker: cloud leases, immutable sources, actual decoding, no image generation. */
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadBridgeSettings} from '../../scripts/mac-tryon-bridge.mjs';
import {validateLocalVideo} from '../../scripts/lib/instagram.mjs';
import {collectInstagramJob} from './collector.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url)),hash=value=>createHash('sha256').update(value).digest('hex');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let stopping=false,activeController;const stop=()=>{stopping=true;activeController?.abort();};process.once('SIGINT',stop);process.once('SIGTERM',stop);
const settings=await loadBridgeSettings(root),local=process.argv.includes('--local'),once=process.argv.includes('--once'),videoOnly=process.argv.includes('--video-only');
const origin=local?`http://localhost:${process.env.V2_PORT||4192}`:settings.V2_SITE_ORIGIN||settings.TRYON_SITE_ORIGIN;
const secret=local?(await readFile(path.join(root,'workspace/v2/local/operator.secret'),'utf8')).trim():settings.CATALOG_V2_WORKER_SECRET||settings.TRYON_BRIDGE_SECRET;
const parsed=new URL(origin);if(parsed.origin!==origin||(!local&&parsed.protocol!=='https:')||local&&parsed.hostname!=='localhost'||typeof secret!=='string'||secret.length<48)throw Error('Configure the private v2 worker connection.');
const cache=path.join(root,'workspace/v2/worker-cache');await mkdir(cache,{recursive:true,mode:0o700});
async function remote(endpoint,body={},form=false){const response=await fetch(origin+'/api/v2/operator/'+endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(form?60000:30000),headers:{authorization:'Bearer '+secret,...(form?{}:{'content-type':'application/json'})},body:form?body:JSON.stringify(body)});if(!response.ok){const error=Error('Worker request returned '+response.status);error.status=response.status;throw error;}return response.json();}
const heartbeat=()=>remote('heartbeat',{capabilities:{collector:!videoOnly,video:true}});
async function progress(job,value){await remote('jobs/'+job.id+'/progress',{leaseToken:job.leaseToken,progress:value});}
const verification=(bytes,v)=>({sha256:hash(bytes),verified:true,verification:'ffprobe-frames-v1',width:v.width,height:v.height,durationMs:Math.round(v.durationSeconds*1000),frameCount:v.frameCount});
async function validate(job){
 const id=job.input.assetId,response=await fetch(origin+`/api/v2/operator/jobs/${job.id}/asset/${id}`,{redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+secret,'x-worker-lease':job.leaseToken}});if(!response.ok)throw Error('Source asset unavailable');
 const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>25*1024*1024||hash(bytes)!==response.headers.get('x-asset-sha256'))throw Error('Source asset changed');
 const file=path.join(cache,job.id+'.mp4');await writeFile(file,bytes,{mode:0o600});const result=await validateLocalVideo(file);await remote('jobs/'+job.id+'/complete',{leaseToken:job.leaseToken,result:{assetId:id,...verification(bytes,result)}});
}
async function collect(job){return collectInstagramJob({job,root,cache,remote,progress:value=>progress(job,value),signal:activeController?.signal,shouldStop:()=>stopping});}

async function execute(job){let timer;activeController=new AbortController();try{timer=setInterval(()=>progress(job,{message:job.kind==='media_validation'?'Checking complete video playback.':'Saving original source content.'}).catch(()=>{}),25000);if(job.kind==='media_validation')await validate(job);else await collect(job);console.log(JSON.stringify({jobId:job.id,status:'complete',kind:job.kind}));}catch(error){let code=stopping?'worker_interrupted':/login|sign.?in|challenge|blocked/i.test(error.message)?'login_required':/rate|quota/i.test(error.message)?'rate_limited':/ffprobe|video|MP4|decod|frame/i.test(error.message)?'media_invalid':'worker_interrupted';try{await remote('jobs/'+job.id+'/fail',{leaseToken:job.leaseToken,code});}catch{}console.log(JSON.stringify({jobId:job.id,status:'stopped',code}));}finally{clearInterval(timer);activeController=null;}}
console.log('The private v2 content worker is running.');
while(!stopping){try{await heartbeat();const{job}=await remote('jobs/claim',videoOnly?{kinds:['media_validation']}:{});if(job)await execute(job);else if(once)break;}catch{if(once)throw Error('The private v2 worker could not connect.');}if(once)break;if(!stopping)await sleep(5000);}
