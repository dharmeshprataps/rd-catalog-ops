/** Cloud-owned intake stages. Workers receive leases; local caches own no state. */
import {Buffer} from 'node:buffer';
import {fail,json,readJson,strictObject,textField,first,all,run,uuid,sha256,nowIso,validId,parseCookie} from './core.mjs';
import {requireMembership,requireShopEditor,SHOP_EDITOR_EXISTS,resolveUser,createInvitation} from './auth.mjs';
import {putAsset,assetView,inspectMedia} from './media.mjs';
import {DEFAULT_PROFILE_POSTS,MAX_PROFILE_POSTS} from './config.mjs';
import {publishedStorefrontRow} from './storefront.mjs';
import {hydrateSourceRows,listSourcePage,sourcePageOptions,sourceSummary} from './source-pagination.mjs';
import {SOURCE_CAPTURE_EVIDENCE,SOURCE_MEDIA_PROVENANCE} from './source-links.mjs';

const IG_START_LIMIT=5,DAY_MS=86400000;
const LEASE_MS=120000,MAX_UPLOAD=25*1024*1024+65536;
const parse=value=>{try{return JSON.parse(value||'{}');}catch{return{};}};
const randomToken=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
const tokenPattern=/^[a-f0-9]{64}$/;
const LIVE="EXISTS(SELECT 1 FROM v2_jobs WHERE id=? AND lease_token_hash=? AND status='leased' AND lease_expires_at>?)";
const liveArgs=job=>[job.id,job.lease_token_hash,Date.now()];
const jobGuard=job=>({sql:LIVE,get args(){return liveArgs(job);}});
const changed=result=>Number(result?.meta?.changes||0);
export const jobView=row=>({id:row.id,kind:row.kind,status:row.status,stage:row.stage,progress:parse(row.progress_json),error:row.error_code?{code:row.error_code,message:row.error_message}:null,createdAt:row.created_at,updatedAt:row.updated_at});
function profile(value){let u;try{u=new URL(value);}catch{fail(400,'Paste a complete Instagram profile link.','invalid_profile');}const match=/^\/([A-Za-z0-9._]{1,30})\/?$/.exec(u.pathname);if(u.protocol!=='https:'||!['instagram.com','www.instagram.com'].includes(u.hostname)||u.port||u.username||u.password||!match||['p','reel','reels','tv','accounts','explore','direct'].includes(match[1].toLowerCase()))fail(400,'Use an Instagram profile link.','invalid_profile');return`https://www.instagram.com/${match[1].toLowerCase()}/`;}
function postUrl(value){let u;try{u=new URL(value);}catch{return null;}const m=/^\/(?:p|reel|tv)\/([A-Za-z0-9_-]{5,100})\/?$/.exec(u.pathname);return u.protocol==='https:'&&['instagram.com','www.instagram.com'].includes(u.hostname)&&!u.port&&!u.username&&!u.password&&m?{url:`https://www.instagram.com${u.pathname.replace(/\/$/,'')}/`,externalId:m[1]}:null;}
export async function workerStatus(env){const row=await first(env,"SELECT * FROM v2_worker_state WHERE id='primary'");const online=!!row&&Date.now()-row.heartbeat<45000&&row.heartbeat<=Date.now()+5000&&Object.values(parse(row.capabilities_json)).some(value=>value===true);return{online,reason:online?'Content processing is available.':'Content processing is currently offline. Saved products remain available.'};}
async function capturedCounts(env,job){return first(env,`SELECT COUNT(*) AS saved,COALESCE(SUM(CASE WHEN EXISTS(
 SELECT 1 FROM v2_source_assets sa JOIN v2_sources s ON s.id=sa.source_id JOIN v2_assets a ON a.id=sa.asset_id AND a.shop_id=s.shop_id
 WHERE sa.source_id=c.source_id AND s.shop_id=? AND a.validation_status='ready' AND a.kind='photo'
  AND a.provenance IN (${SOURCE_MEDIA_PROVENANCE}) AND ${SOURCE_CAPTURE_EVIDENCE}) THEN 1 ELSE 0 END),0) AS usable
 FROM (SELECT DISTINCT source_id FROM v2_captures WHERE job_id=?) c`,job.shop_id,job.id);}
async function queueSellerImport(request,env,user,shopId){
 const data=strictObject(await readJson(request),['profileUrl','limit','requestId']);
 const profileUrl=profile(data.profileUrl),limit=data.limit??DEFAULT_PROFILE_POSTS;
 if(!Number.isInteger(limit)||limit<1||limit>MAX_PROFILE_POSTS||!validId(data.requestId))
  fail(400,'Choose 1–100 posts and a fresh request ID.','invalid_import');
 const input=JSON.stringify({profileUrl,limit});
 const prior=await first(env,'SELECT * FROM v2_jobs WHERE shop_id=? AND request_id=?',shopId,data.requestId);
 if(prior){
  await requireShopEditor(env,user.id,shopId);
  if(prior.kind!=='instagram_import'||prior.input_json!==input)
   fail(409,'This request already contains a different import.','import_conflict');
  return json({job:jobView(prior)});
 }
 const active=await first(env,"SELECT * FROM v2_jobs WHERE shop_id=? AND kind='instagram_import' AND status IN ('queued','leased') LIMIT 1",shopId);
 if(active){
  await requireShopEditor(env,user.id,shopId);
  if(active.input_json!==input)fail(409,'Another profile import is already waiting. Finish or cancel it first.','import_conflict');
  return json({job:jobView(active),reused:true});
 }
 const id=uuid(),stamp=nowIso();
 const inserted=await run(env,`INSERT INTO v2_jobs(id,shop_id,kind,status,stage,request_id,input_json,progress_json,attempts,created_at,updated_at)
  SELECT ?,?,'instagram_import','queued','collect',?,?,'{}',0,?,?
  WHERE ${SHOP_EDITOR_EXISTS}
   AND NOT EXISTS(SELECT 1 FROM v2_jobs WHERE shop_id=? AND kind='instagram_import' AND status IN ('queued','leased'))
   AND (SELECT COUNT(*) FROM v2_jobs WHERE status='queued')<100
  ON CONFLICT(shop_id,request_id) DO NOTHING`,id,shopId,data.requestId,input,stamp,stamp,shopId,user.id,shopId);
 const job=await first(env,"SELECT * FROM v2_jobs WHERE shop_id=? AND kind='instagram_import' AND request_id=? AND input_json=?",shopId,data.requestId,input);
 await requireShopEditor(env,user.id,shopId);
 if(!job)fail(409,'An import is already waiting or the queue changed. Refresh its progress.','import_conflict');
 return json({job:jobView(job)},changed(inserted)?201:200);
}

export async function handleJobs(request,env,user,shopId,tail){
 const write=request.method==='POST';
 if(write)await requireShopEditor(env,user.id,shopId);
 else await requireMembership(env,user.id,shopId);
 if(tail==='imports'&&request.method==='GET')return json({jobs:(await all(env,"SELECT * FROM v2_jobs WHERE shop_id=? AND kind='instagram_import' ORDER BY created_at DESC,id LIMIT 50",shopId)).map(jobView),worker:await workerStatus(env)});
 if(tail==='imports'&&write)return queueSellerImport(request,env,user,shopId);
 if(tail==='sources'&&request.method==='GET'){
  const options=sourcePageOptions(new URL(request.url).searchParams,shopId);
  return json(options?await listSourcePage(env,shopId,user.id,options):await listSources(env,shopId));
 }
 const route=/^imports\/([^/]+)(?:\/(cancel|retry))?$/.exec(tail);
 if(!route)fail(404,'This import action is unavailable.','not_found');
 const job=await first(env,"SELECT * FROM v2_jobs WHERE id=? AND shop_id=? AND kind='instagram_import'",route[1],shopId);
 if(!job)fail(404,'Import not found.','job_not_found');
 const action=route[2];
 if(!action&&request.method==='GET')return json({job:jobView(job)});
 if(!write)fail(404,'This import action is unavailable.','not_found');
 strictObject(await readJson(request),[]);
 if(action==='cancel'){
  await run(env,`UPDATE v2_jobs SET status='cancelled',lease_token_hash=NULL,lease_expires_at=NULL,updated_at=?
   WHERE id=? AND shop_id=? AND kind='instagram_import' AND status IN ('queued','leased','blocked','partial')
    AND ${SHOP_EDITOR_EXISTS}`,nowIso(),job.id,shopId,shopId,user.id);
 }else if(action==='retry'){
  if(!['blocked','partial','failed'].includes(job.status))fail(409,'Only a stopped import can be resumed.','job_not_retryable');
  const result=await run(env,`UPDATE v2_jobs SET status='queued',attempts=0,error_code=NULL,error_message=NULL,
   lease_token_hash=NULL,lease_expires_at=NULL,updated_at=?
   WHERE id=? AND shop_id=? AND kind='instagram_import' AND status=?
    AND NOT EXISTS(SELECT 1 FROM v2_jobs WHERE shop_id=? AND kind='instagram_import' AND status IN ('queued','leased') AND id<>?)
    AND (SELECT COUNT(*) FROM v2_jobs WHERE status='queued')<100 AND ${SHOP_EDITOR_EXISTS}`,nowIso(),job.id,shopId,job.status,shopId,job.id,shopId,user.id);
  if(!changed(result)){
   await requireShopEditor(env,user.id,shopId);
   fail(409,'Another import is already waiting, or this import changed. Refresh before resuming.','import_conflict');
  }
 }
 const current=await first(env,'SELECT * FROM v2_jobs WHERE id=? AND shop_id=?',job.id,shopId);
 await requireShopEditor(env,user.id,shopId);
 return json({job:jobView(current)});
}
export async function listSources(env,shopId){
 const rows=await all(env,'SELECT * FROM v2_sources WHERE shop_id=? ORDER BY created_at,id LIMIT 100',shopId),sources=await hydrateSourceRows(env,shopId,rows);
 return{sources,summary:sourceSummary(sources)};
}
export async function requireOperator(request,env){const secret=env.CATALOG_V2_WORKER_SECRET||env.TRYON_BRIDGE_SECRET;if(typeof secret!=='string'||secret.length<48)fail(503,'Processing is not configured.','worker_unavailable');const a=await sha256(request.headers.get('authorization')||''),b=await sha256('Bearer '+secret);let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);if(diff)fail(401,'Worker authentication required.','worker_unauthorised');}
async function lease(env,id,token){if(!validId(id)||!tokenPattern.test(token||''))fail(409,'This job lease is unavailable.','lease_expired');const row=await first(env,"SELECT * FROM v2_jobs WHERE id=? AND status='leased' AND lease_token_hash=? AND lease_expires_at>?",id,await sha256(token),Date.now());if(!row)fail(409,'This job lease expired or was cancelled.','lease_expired');return row;}
async function renew(env,row){const result=await run(env,"UPDATE v2_jobs SET lease_expires_at=?,updated_at=? WHERE id=? AND lease_token_hash=? AND status='leased' AND lease_expires_at>?",Date.now()+LEASE_MS,nowIso(),row.id,row.lease_token_hash,Date.now());if(changed(result)!==1)fail(409,'This job lease expired or was cancelled.','lease_expired');}
function progressData(value){strictObject(value,['saved','usable','drafts','total','message']);const result={};for(const k of ['saved','usable','drafts','total'])if(value[k]!==undefined){if(!Number.isInteger(value[k])||value[k]<0||value[k]>1000)fail(400,'Invalid progress.','invalid_progress');result[k]=value[k];}if(value.message!==undefined)result.message=textField(value.message,'progress message',{max:250});return result;}
const messages={login_required:'Sign in to Instagram in the content worker, then resume this import.',rate_limited:'Instagram limited collection. Your saved media is available; resume later.',source_unavailable:'This source is unavailable. Saved content is preserved.',media_invalid:'This file could not be fully decoded. Choose a different original file.',worker_interrupted:'Processing stopped. Completed source media is preserved.',network_error:'The transfer stopped. Resume this stage without uploading successful files again.'};
function validateDecoded(asset,result,assetId){
 strictObject(result,['assetId','sha256','verified','verification','width','height','durationMs','frameCount']);
 if(!asset||asset.kind!=='video'||result.assetId!==assetId||result.sha256!==asset.sha256||result.verified!==true||result.verification!=='ffprobe-frames-v1'||!Number.isInteger(result.frameCount)||result.frameCount<6||result.frameCount>10000000||!Number.isFinite(result.durationMs)||result.durationMs<500||result.durationMs>86400000||![result.width,result.height].every(v=>Number.isInteger(v)&&v>=64&&v<=16384))fail(400,'A complete decoded video and matching source hash are required.','invalid_verification');
 if(asset.width&&asset.width!==result.width||asset.height&&asset.height!==result.height)fail(400,'Decoded dimensions must match the uploaded source.','invalid_verification');
}
async function decodedStatements(env,job,assetId,result){
 const asset=await first(env,'SELECT * FROM v2_assets WHERE id=? AND shop_id=?',assetId,job.shop_id);validateDecoded(asset,result,assetId);
 const previous=parse(asset.quality_json),quality={...previous,decoder:result.verification,fullDecode:true,verifiedSha256:result.sha256,frameCount:result.frameCount,checks:[...new Set([...(previous.checks||[]),'full_video_decode'])]};
 return [env.DB.prepare(`UPDATE v2_assets SET validation_status='ready',width=?,height=?,duration_ms=?,quality_json=? WHERE id=? AND shop_id=? AND ${LIVE}`).bind(result.width,result.height,result.durationMs,JSON.stringify(quality),assetId,job.shop_id,...liveArgs(job)),env.DB.prepare(`UPDATE v2_shops SET draft_version=draft_version+1,updated_at=? WHERE id=? AND ${LIVE}`).bind(nowIso(),job.shop_id,...liveArgs(job))];
}

export async function handleOperator(request,env,path){
 await requireOperator(request,env);
 if(path==='heartbeat'&&request.method==='POST'){const d=strictObject(await readJson(request),['capabilities']);strictObject(d.capabilities,['collector','video']);if(Object.values(d.capabilities).some(v=>typeof v!=='boolean'))fail(400,'Invalid worker capability.','invalid_capability');await run(env,"INSERT INTO v2_worker_state(id,heartbeat,capabilities_json) VALUES('primary',?,?) ON CONFLICT(id) DO UPDATE SET heartbeat=excluded.heartbeat,capabilities_json=excluded.capabilities_json",Date.now(),JSON.stringify(d.capabilities));return json({ok:true});}
 if(path==='invitations'&&request.method==='POST')return json(await createInvitation(env,await readJson(request)),201);
 if(path==='jobs/claim'&&request.method==='POST'){
  const d=strictObject(await readJson(request),['kinds']),kinds=d.kinds??['media_validation','instagram_import'];if(!Array.isArray(kinds)||!kinds.length||kinds.some(k=>!['media_validation','instagram_import'].includes(k)))fail(400,'Use supported job kinds.','invalid_job_kind');
  await run(env,"UPDATE v2_jobs SET status=CASE WHEN attempts<3 THEN 'queued' ELSE 'failed' END,lease_token_hash=NULL,lease_expires_at=NULL,error_code='worker_interrupted',error_message=?,updated_at=? WHERE status='leased' AND lease_expires_at<=?",messages.worker_interrupted,nowIso(),Date.now());
  const row=await first(env,`SELECT * FROM v2_jobs WHERE status='queued' AND kind IN (${kinds.map(()=>'?').join(',')}) AND attempts<3 ORDER BY CASE kind WHEN 'media_validation' THEN 0 ELSE 1 END,created_at,id LIMIT 1`,...kinds);if(!row)return json({job:null});
  const token=randomToken(),hash=await sha256(token),now=Date.now(),stamp=nowIso(),instagram=row.kind==='instagram_import';
  const capacity=instagram?" AND NOT EXISTS(SELECT 1 FROM v2_jobs WHERE kind='instagram_import' AND status='leased') AND (SELECT COUNT(*) FROM v2_events WHERE type='instagram_started' AND created_at>?)<?":'';
  const statements=[env.DB.prepare(`UPDATE v2_jobs SET status='leased',lease_token_hash=?,lease_expires_at=?,attempts=attempts+1,error_code=NULL,error_message=NULL,updated_at=? WHERE id=? AND status='queued'${capacity}`).bind(hash,now+LEASE_MS,stamp,row.id,...(instagram?[new Date(now-DAY_MS).toISOString(),IG_START_LIMIT]:[]))];
  if(instagram)statements.push(env.DB.prepare("INSERT INTO v2_events(id,shop_id,job_id,type,payload_json,created_at) SELECT ?,?,?,'instagram_started',?,? WHERE EXISTS(SELECT 1 FROM v2_jobs WHERE id=? AND status='leased' AND lease_token_hash=?)").bind(uuid(),row.shop_id,row.id,JSON.stringify({attempt:row.attempts+1}),stamp,row.id,hash));
  const result=await env.DB.batch(statements);if(changed(result[0])!==1)return json({job:null});
  if(instagram)await run(env,"DELETE FROM v2_events WHERE id IN(SELECT id FROM v2_events WHERE type='instagram_started' AND created_at<? ORDER BY created_at,id LIMIT 100)",new Date(now-7*DAY_MS).toISOString());
  const saved=await first(env,"SELECT * FROM v2_jobs WHERE id=? AND status='leased' AND lease_token_hash=?",row.id,hash);if(!saved)return json({job:null});return json({job:{...jobView(saved),shopId:saved.shop_id,input:parse(saved.input_json),leaseToken:token}});
 }
 const m=/^jobs\/([^/]+)\/(progress|source|assets|complete|fail|asset\/([^/]+))$/.exec(path);if(!m)fail(404,'Worker action not found.','not_found');
 const token=request.method==='GET'?request.headers.get('x-worker-lease'):null;
 if(m[2].startsWith('asset/')&&request.method==='GET'){
  const job=await lease(env,m[1],token),asset=await first(env,'SELECT * FROM v2_assets WHERE id=? AND shop_id=?',m[3],job.shop_id);if(!asset||job.kind!=='media_validation'||parse(job.input_json).assetId!==asset.id)fail(404,'Asset unavailable.','asset_not_found');const object=await env.BUCKET.get(asset.object_key);if(!object)fail(404,'Asset unavailable.','asset_not_found');return new Response(object.body??await object.arrayBuffer(),{headers:{'content-type':asset.mime_type,'cache-control':'private, no-store','x-asset-sha256':asset.sha256}});
 }
 if(request.method!=='POST')fail(405,'Use POST for worker commands.','method_not_allowed');
 if(m[2]==='assets')return uploadSourceAsset(request,env,m[1]);
 const d=await readJson(request,128*1024),job=await lease(env,m[1],d.leaseToken);
 if(m[2]==='progress'){strictObject(d,['leaseToken','progress']);const p=progressData(d.progress),result=await run(env,"UPDATE v2_jobs SET progress_json=json_set(json_patch(progress_json,?),'$.saved',MAX(COALESCE(json_extract(progress_json,'$.saved'),0),?),'$.usable',MAX(COALESCE(json_extract(progress_json,'$.usable'),0),?),'$.drafts',MAX(COALESCE(json_extract(progress_json,'$.drafts'),0),?),'$.total',MAX(COALESCE(json_extract(progress_json,'$.total'),0),?)),lease_expires_at=?,updated_at=? WHERE id=? AND lease_token_hash=? AND status='leased' AND lease_expires_at>?",JSON.stringify(p),p.saved||0,p.usable||0,p.drafts||0,p.total||0,Date.now()+LEASE_MS,nowIso(),job.id,job.lease_token_hash,Date.now());if(changed(result)!==1)fail(409,'This job lease expired or was cancelled.','lease_expired');return json({ok:true});}
 if(m[2]==='source')return saveSource(env,job,d);
 if(m[2]==='fail'){
  strictObject(d,['leaseToken','code']);const code=Object.hasOwn(messages,d.code)?d.code:'worker_interrupted',counts=job.kind==='instagram_import'?await capturedCounts(env,job):null,progress={...parse(job.progress_json),...(counts||{})},partial=Number(counts?.saved??progress.saved)>0,status=code==='login_required'||code==='rate_limited'?'blocked':partial?'partial':'failed';
  const statements=[];
  if(job.kind==='media_validation'){const input=parse(job.input_json);statements.push(env.DB.prepare(`UPDATE v2_assets SET validation_status='rejected',quality_json=? WHERE id=? AND shop_id=? AND validation_status='pending' AND ${LIVE}`).bind(JSON.stringify({rejected:true,reason:code}),input.assetId,job.shop_id,...liveArgs(job)));}
  statements.push(env.DB.prepare("UPDATE v2_jobs SET status=?,progress_json=?,error_code=?,error_message=?,lease_token_hash=NULL,lease_expires_at=NULL,updated_at=? WHERE id=? AND status='leased' AND lease_token_hash=? AND lease_expires_at>?").bind(status,JSON.stringify(progress),code,messages[code],nowIso(),job.id,job.lease_token_hash,Date.now()));
  const result=await env.DB.batch(statements);if(changed(result.at(-1))!==1)fail(409,'This job lease expired or was cancelled.','lease_expired');return json({job:jobView(await first(env,'SELECT * FROM v2_jobs WHERE id=?',job.id))});
 }
 if(m[2]==='complete'){
  strictObject(d,['leaseToken','result']);const statements=[];
  if(job.kind==='media_validation')statements.push(...await decodedStatements(env,job,parse(job.input_json).assetId,d.result));
  else{strictObject(d.result,['saved','usable']);for(const k of ['saved','usable'])if(!Number.isInteger(d.result[k])||d.result[k]<0||d.result[k]>100)fail(400,'Invalid source result.','invalid_result');if(d.result.usable>d.result.saved)fail(400,'Usable media cannot exceed saved sources.','invalid_result');const counts=await capturedCounts(env,job);d.result={saved:counts.saved,usable:counts.usable};}
  statements.push(env.DB.prepare("UPDATE v2_jobs SET status='complete',stage=?,progress_json=?,lease_token_hash=NULL,lease_expires_at=NULL,updated_at=? WHERE id=? AND status='leased' AND lease_token_hash=? AND lease_expires_at>?").bind(job.kind==='media_validation'?'validated':'ready_for_review',JSON.stringify(d.result),nowIso(),job.id,job.lease_token_hash,Date.now()));
  const result=await env.DB.batch(statements);if(changed(result.at(-1))!==1)fail(409,'This job lease expired or was cancelled.','lease_expired');return json({job:jobView(await first(env,'SELECT * FROM v2_jobs WHERE id=?',job.id))});
 }
 fail(404,'Worker action not found.','not_found');
}
async function saveSource(env,job,d){
 if(job.kind!=='instagram_import')fail(400,'This job cannot collect source posts.','wrong_job_kind');strictObject(d,['leaseToken','externalId','url','caption','metadata','assetIds']);const link=postUrl(d.url);if(!link||link.externalId!==d.externalId)fail(400,'The media must match its exact source post.','invalid_source');const caption=textField(d.caption??'','caption',{max:5000}),metadata=strictObject(d.metadata??{},['publishedAt','sourceVerification']),ids=d.assetIds??[];
 if(metadata.publishedAt!==undefined&&metadata.publishedAt!==null&&(typeof metadata.publishedAt!=='string'||metadata.publishedAt.length>80)||metadata.sourceVerification!==undefined&&(typeof metadata.sourceVerification!=='string'||metadata.sourceVerification.length>100))fail(400,'Use bounded source evidence.','invalid_source');
 if(!Array.isArray(ids)||ids.length>8||new Set(ids).size!==ids.length||ids.some(id=>!validId(id)))fail(400,'Use bounded source media references.','invalid_source_assets');
 let source=await first(env,"SELECT * FROM v2_sources WHERE shop_id=? AND provider='instagram' AND external_id=?",job.shop_id,d.externalId);const id=source?.id??uuid(),stamp=nowIso();
 const files=ids.length?await all(env,`SELECT * FROM v2_assets WHERE shop_id=? AND id IN (${ids.map(()=>'?').join(',')})`,job.shop_id,...ids):[];
 if(files.length!==ids.length||files.some(a=>a.validation_status!=='ready'||!['instagram_original','video_frame','seller_upload'].includes(a.provenance)))fail(400,'Use verified original media from this source.','invalid_source_assets');
 for(const asset of files)if(!await first(env,`SELECT a.id FROM v2_assets a JOIN v2_sources s ON s.id=? AND s.shop_id=a.shop_id
  WHERE a.id=? AND a.shop_id=? AND ((a.source_post_id=s.id AND a.provenance IN ('instagram_original','video_frame'))
   OR EXISTS(SELECT 1 FROM v2_source_assets edge WHERE edge.source_id=s.id AND edge.asset_id=a.id AND ${SOURCE_CAPTURE_EVIDENCE}))`,id,asset.id,job.shop_id))fail(400,'Use media verified for this exact source post.','invalid_source_assets');
 if(!source){
  const max=parse(job.input_json).limit||100,count=await first(env,"SELECT COUNT(*) AS count FROM v2_job_stages WHERE job_id=? AND stage='capture'",job.id);if(count.count>=max)fail(429,'This import has reached its requested source limit.','source_limit');
  await env.DB.prepare(`INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,caption,status,metadata_json,version,created_at,updated_at) SELECT ?,?,'instagram',?,?,?,'captured',?,1,?,? WHERE ${LIVE} ON CONFLICT(shop_id,provider,external_id) DO NOTHING`).bind(id,job.shop_id,d.externalId,link.url,caption,JSON.stringify(metadata),stamp,stamp,...liveArgs(job)).run();source=await first(env,"SELECT * FROM v2_sources WHERE shop_id=? AND provider='instagram' AND external_id=?",job.shop_id,d.externalId);
 }
 if(!source)fail(409,'The source claim changed.','lease_expired');
 const inputHash=await sha256(JSON.stringify({url:link.url,caption,metadata,assetIds:ids})),captureId=uuid();
 const ready=`(SELECT COUNT(*) FROM v2_assets a JOIN v2_sources s ON s.id=? AND s.shop_id=a.shop_id
  WHERE a.shop_id=? AND a.validation_status='ready' AND a.provenance IN (${SOURCE_MEDIA_PROVENANCE}) AND a.id IN(SELECT value FROM json_each(?))
   AND ((a.source_post_id=s.id AND a.provenance IN ('instagram_original','video_frame')) OR EXISTS(
    SELECT 1 FROM v2_source_assets edge WHERE edge.source_id=s.id AND edge.asset_id=a.id AND ${SOURCE_CAPTURE_EVIDENCE})))=?`,readyArgs=[source.id,job.shop_id,JSON.stringify(ids),ids.length];
 const statements=[env.DB.prepare(`INSERT INTO v2_captures(id,source_id,job_id,content_hash,metadata_json,created_at) SELECT ?,?,?,?,?,? WHERE ${LIVE} AND ${ready} ON CONFLICT(source_id,job_id,content_hash) DO NOTHING`).bind(captureId,source.id,job.id,inputHash,JSON.stringify({caption,...metadata,assetIds:ids}),stamp,...liveArgs(job),...readyArgs)];
 for(const [position,assetId]of ids.entries())statements.push(env.DB.prepare(`INSERT INTO v2_source_assets(source_id,asset_id,position) SELECT ?,?,? WHERE ${LIVE} AND ${ready} ON CONFLICT(source_id,asset_id) DO UPDATE SET position=excluded.position`).bind(source.id,assetId,position,...liveArgs(job),...readyArgs));
 statements.push(env.DB.prepare(`INSERT INTO v2_job_stages(id,job_id,stage_key,source_id,stage,status,output_json,attempt_count,updated_at) SELECT ?,?,?,?,?,'complete',?,1,? WHERE ${LIVE} AND ${ready} ON CONFLICT(job_id,stage_key) DO UPDATE SET output_json=excluded.output_json,updated_at=excluded.updated_at`).bind(uuid(),job.id,'source:'+source.id,source.id,'capture',JSON.stringify({assetIds:ids}),stamp,...liveArgs(job),...readyArgs));
 const result=await env.DB.batch(statements);if(changed(result.at(-1))!==1)fail(409,'This source or its media changed.','lease_expired');await renew(env,job);return json({source:{id:source.id,url:source.canonical_url}});
}

async function uploadSourceAsset(request,env,jobId){
 const declared=Number(request.headers.get('content-length')||0);if(declared>MAX_UPLOAD)fail(413,'The source file is too large.','file_too_large');
 const reader=request.body?.getReader(),chunks=[];let size=0;if(!reader)fail(400,'Choose source media.','missing_file');try{for(;;){const{done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_UPLOAD){await reader.cancel();fail(413,'The source file is too large.','file_too_large');}chunks.push(value);}}finally{reader.releaseLock();}
 let f;try{f=await new Response(Buffer.concat(chunks,size),{headers:{'content-type':request.headers.get('content-type')}}).formData();}catch{fail(400,'Invalid source upload.','invalid_upload');}
 const allowed=['leaseToken','sourceId','provenance','parentAssetId','frameTimestampMs','quality','file'],entries=[...f];if(entries.some(([k])=>!allowed.includes(k))||new Set(entries.map(([k])=>k)).size!==entries.length)fail(400,'Unsupported source upload fields.','invalid_upload');
 const job=await lease(env,jobId,f.get('leaseToken')),source=await first(env,'SELECT * FROM v2_sources WHERE id=? AND shop_id=?',f.get('sourceId'),job.shop_id);if(job.kind!=='instagram_import'||!source||!await first(env,"SELECT id FROM v2_job_stages WHERE job_id=? AND source_id=? AND stage='capture'",job.id,source.id))fail(400,'Register this exact job source before uploading its media.','invalid_source');
 const provenance=f.get('provenance');if(!['instagram_original','video_frame'].includes(provenance))fail(400,'Browser screenshots are not accepted.','invalid_provenance');
 const file=f.get('file');if(!file||typeof file==='string')fail(400,'Send one original source file.','missing_file');let quality;try{const rawQuality=f.get('quality')||'{}';if(typeof rawQuality!=='string'||rawQuality.length>4096)throw Error();quality=JSON.parse(rawQuality);}catch{fail(400,'Invalid quality evidence.','invalid_quality');}
 const bytes=await file.arrayBuffer(),metadata=inspectMedia(bytes),digest=await sha256(bytes);
 if(metadata.kind==='video'){validateDecoded({...metadata,sha256:digest}, {...quality,assetId:'pending'},'pending');}
 else{strictObject(quality,['sourceVerification','sourceUrl','parentSha256']);if(quality.sourceVerification!==undefined&&(typeof quality.sourceVerification!=='string'||quality.sourceVerification.length>100)||quality.parentSha256!==undefined&&!tokenPattern.test(quality.parentSha256))fail(400,'Use bounded source quality evidence.','invalid_quality');}
 if(quality.sourceUrl!==undefined&&postUrl(quality.sourceUrl)?.externalId!==source.external_id)fail(400,'The image evidence must match its exact source post.','invalid_source');
 const parentId=f.get('parentAssetId')||null;
 if(provenance==='video_frame'){
  const parent=parentId?await first(env,'SELECT * FROM v2_assets WHERE id=? AND shop_id=?',parentId,job.shop_id):null;
  if(!parent||!await first(env,'SELECT source_id FROM v2_source_assets WHERE source_id=? AND asset_id=?',source.id,parentId))fail(400,'The frame parent must belong to this exact source post.','invalid_provenance');
 }
 const asset=await putAsset(env,job.shop_id,{bytes,provenance,sourcePostId:source.id,parentAssetId:parentId,frameTimestampMs:f.has('frameTimestampMs')?Number(f.get('frameTimestampMs')):null,quality,guard:jobGuard(job)});
 if(asset.kind==='video'){
  const statements=await decodedStatements(env,job,asset.id,{...quality,assetId:asset.id});const results=await env.DB.batch(statements);if(changed(results[0])!==1)fail(409,'This source lease expired.','lease_expired');
 }
 const result=await env.DB.batch([env.DB.prepare(`INSERT INTO v2_source_assets(source_id,asset_id,position) SELECT ?,?,? WHERE ${LIVE} ON CONFLICT(source_id,asset_id) DO UPDATE SET position=v2_source_assets.position`).bind(source.id,asset.id,Number.MAX_SAFE_INTEGER,...liveArgs(job)),env.DB.prepare(`INSERT INTO v2_job_stages(id,job_id,stage_key,source_id,stage,status,output_json,attempt_count,updated_at) SELECT ?,?,?,?,'asset_attestation','complete',?,1,? WHERE ${LIVE} ON CONFLICT(job_id,stage_key) DO UPDATE SET output_json=excluded.output_json,updated_at=excluded.updated_at`).bind(uuid(),job.id,'asset:'+source.id+':'+asset.id,source.id,JSON.stringify({assetId:asset.id,sha256:digest,provenance,parentAssetId:parentId,frameTimestampMs:f.has('frameTimestampMs')?Number(f.get('frameTimestampMs')):null,quality}),nowIso(),...liveArgs(job))]);if(changed(result[0])!==1)fail(409,'This source lease expired.','lease_expired');await renew(env,job);return json({asset:assetView(await first(env,'SELECT * FROM v2_assets WHERE id=?',asset.id))},201);

}
export async function insights(env,shopId){
 const totals=await all(env,'SELECT type,COUNT(*) AS count FROM v2_metric_events WHERE shop_id=? AND created_at>=? GROUP BY type',shopId,new Date(Date.now()-30*86400000).toISOString()),map=Object.fromEntries(totals.map(r=>[r.type,r.count]));
 const rows=await all(env,'SELECT status,COUNT(*) AS count FROM v2_products WHERE shop_id=? GROUP BY status',shopId),status=Object.fromEntries(rows.map(r=>[r.status,r.count]));
 return{summary:{visits:map.page_view||0,productOpens:map.product_view||0,reelPlays:map.reel_play||0,whatsappTaps:map.whatsapp_click||0},health:{drafts:status.draft||0,active:status.active||0,missingImages:(await first(env,'SELECT COUNT(*) AS count FROM v2_products WHERE shop_id=? AND cover_asset_id IS NULL',shopId)).count,processingMedia:(await first(env,"SELECT COUNT(*) AS count FROM v2_assets WHERE shop_id=? AND validation_status IN ('pending','uploading')",shopId)).count},imports:await workerStatus(env)};
}
export async function recordMetric(request,env,slug){
 const d=strictObject(await readJson(request,4096),['type','productId']);if(!['page_view','product_view','reel_play','whatsapp_click'].includes(d.type))fail(400,'Unsupported event.','invalid_event');
 const published=await publishedStorefrontRow(env,slug);if(!published)fail(404,'Shop not found.','not_found');
 const shop={id:published.shop_id},pub={id:published.publication_id},snap=parse(published.snapshot_json);if(d.type!=='page_view'&&!validId(d.productId))fail(400,'Use a published product for this event.','invalid_event');if(d.productId&&!snap.products?.some(p=>p.id===d.productId))fail(400,'Use a published product.','invalid_event');
 const user=await resolveUser(request,env);if(user&&await first(env,'SELECT shop_id FROM v2_memberships WHERE shop_id=? AND account_id=?',shop.id,user.id))return json({recorded:false});
 const prior=parseCookie(request,'__Host-rdai_v2_visit'),token=tokenPattern.test(prior||'')?prior:randomToken(),day=nowIso().slice(0,10),sessionHash=await sha256((env.CATALOG_V2_WORKER_SECRET||env.TRYON_BRIDGE_SECRET||'v2')+':'+shop.id+':'+day+':'+token),id=await sha256([shop.id,sessionHash,day,d.type,d.productId||''].join(':'));
 const result=await env.DB.prepare('INSERT INTO v2_metric_events(id,shop_id,product_id,publication_id,type,session_hash,created_at) SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM v2_metric_events WHERE shop_id=? AND created_at>=?)<10000 ON CONFLICT(id) DO NOTHING').bind(id,shop.id,d.productId||null,pub.id,d.type,sessionHash,nowIso(),shop.id,day+'T00:00:00.000Z').run();
 return json({recorded:changed(result)===1},200,{'set-cookie':`__Host-rdai_v2_visit=${token}; Path=/; Max-Age=1800; Secure; HttpOnly; SameSite=Lax`});
}
