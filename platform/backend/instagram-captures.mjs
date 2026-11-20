/** Persist source collection independently of AI product grouping. */
import { Buffer } from 'node:buffer';
import { fail, strictObject, canonicalReelUrl } from './catalog-commands.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const SOURCE=/^[A-Za-z0-9._:-]{1,160}$/;
const first=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).first();
const all=async(env,sql,...values)=>(await env.DB.prepare(sql).bind(...values).all()).results||[];
const digest=async data=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data))).toString('hex');
const photoIds=row=>{try{const ids=JSON.parse(row.photo_media_ids_json);return Array.isArray(ids)?ids.filter(id=>UUID.test(id)):[];}catch{return[];}};
const viewMedia=media=>({id:media.id,url:`/api/platform/media/${media.id}`,mimeType:media.mime_type,size:media.byte_size,kind:media.kind});

async function readBody(request){
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))fail(415,'Send captured sources as JSON.');
  const reader=request.body?.getReader();if(!reader)fail(400,'Send captured sources.');let size=0;const chunks=[];
  try{for(;;){const{done,value}=await reader.read();if(done)break;size+=value.length;if(size>128*1024){await reader.cancel();fail(413,'The captured source batch is too large.');}chunks.push(value);}}finally{reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks,size).toString('utf8'));}catch{fail(400,'Invalid captured sources.');}
}

/** Called only after the private worker bridge has authenticated the request. */
export async function handleCapturedSourceUpload(request,env,jobId,now=Date.now()){
  if(request.method!=='POST'||!UUID.test(jobId||''))fail(404,'Import not found.');
  const input=await readBody(request);strictObject(input,['claimToken','sources']);
  if(!UUID.test(input.claimToken||'')||!Array.isArray(input.sources)||input.sources.length<1||input.sources.length>8)fail(400,'Send 1–8 captured source posts.');
  const job=await first(env,'SELECT * FROM instagram_import_jobs WHERE id=? AND claim_token=?',jobId,input.claimToken);
  if(!job||!['collecting','analyzing','applying','completed','failed'].includes(job.status))fail(409,'This capture claim is no longer available.');
  const assets=new Map((await all(env,'SELECT m.* FROM instagram_import_assets a JOIN media m ON m.id=a.media_id AND m.shop_id=? WHERE a.job_id=? AND a.ready=1',job.shop_id,job.id)).map(media=>[media.id,media]));
  const ids=new Set(),urls=new Set(),positions=new Set(),records=[];
  for(const source of input.sources){
    strictObject(source,['sourcePostId','url','position','caption','photoMediaIds','videoMediaId']);
    if(!SOURCE.test(source.sourcePostId||'')||ids.has(source.sourcePostId))fail(400,'Captured source IDs must be unique.');ids.add(source.sourcePostId);
    const url=canonicalReelUrl(source.url);if(!url||url!==source.url||urls.has(url))fail(400,'Use a canonical source post link.');urls.add(url);
    if(!Number.isSafeInteger(source.position)||source.position<0||source.position>=job.post_limit||positions.has(source.position))fail(400,'Use the captured profile position.');positions.add(source.position);
    if(typeof source.caption!=='string'||source.caption.length>5000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(source.caption))fail(400,'Use a bounded source caption.');
    if(!Array.isArray(source.photoMediaIds)||source.photoMediaIds.length>4||new Set(source.photoMediaIds).size!==source.photoMediaIds.length||source.photoMediaIds.some(id=>!UUID.test(id)||assets.get(id)?.kind!=='photo'))fail(400,'Use photos captured by this exact import.');
    if(source.videoMediaId!==null&&(!UUID.test(source.videoMediaId||'')||assets.get(source.videoMediaId)?.kind!=='video'))fail(400,'Use a video captured by this exact import.');
    const inputHash=await digest(JSON.stringify(source));
    const existing=await first(env,'SELECT input_hash FROM instagram_captured_posts WHERE job_id=? AND source_post_id=?',job.id,source.sourcePostId);
    if(existing&&existing.input_hash!==inputHash)fail(409,'This captured source already has different contents.');
    records.push({...source,id:crypto.randomUUID(),inputHash});
  }
  const date=new Date(now).toISOString();
  try{await env.DB.batch(records.map(source=>env.DB.prepare("INSERT INTO instagram_captured_posts(id,shop_id,job_id,source_post_id,source_url,position,caption,photo_media_ids_json,video_media_id,input_hash,captured_at) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM instagram_import_jobs WHERE id=? AND claim_token=? AND status IN ('collecting','analyzing','applying','completed','failed')) AND (SELECT COUNT(*) FROM instagram_captured_posts WHERE job_id=?)<? ON CONFLICT(job_id,source_post_id) DO NOTHING").bind(source.id,job.shop_id,job.id,source.sourcePostId,source.url,source.position,source.caption,JSON.stringify(source.photoMediaIds),source.videoMediaId,source.inputHash,date,job.id,input.claimToken,job.id,job.post_limit)));}catch(error){if(/unique constraint|constraint failed/i.test(String(error?.message)))fail(409,'A source URL or profile position is already captured.');throw error;}
  const saved=await all(env,'SELECT source_post_id,input_hash FROM instagram_captured_posts WHERE job_id=?',job.id),bySource=new Map(saved.map(row=>[row.source_post_id,row.input_hash]));
  if(records.some(source=>bySource.get(source.sourcePostId)!==source.inputHash))fail(409,'This capture changed or was cancelled before saving.');
  await env.DB.prepare("UPDATE instagram_import_jobs SET updated_at=? WHERE id=? AND claim_token=? AND status IN ('collecting','analyzing')").bind(now,job.id,input.claimToken).run();
  return Response.json({saved:records.length,totalCaptured:saved.length},{headers:{'cache-control':'private, no-store','x-content-type-options':'nosniff'}});
}

/** Authenticated shop projection; raw source content is never an editing command. */
export async function listStoredInstagramSources(env,shop){
  const rows=await all(env,'SELECT c.*,j.status AS import_status FROM instagram_captured_posts c JOIN instagram_import_jobs j ON j.id=c.job_id AND j.shop_id=c.shop_id WHERE c.shop_id=? ORDER BY c.captured_at DESC,c.position,c.id LIMIT 300',shop.id);
  const files=new Map((await all(env,'SELECT * FROM media WHERE shop_id=?',shop.id)).map(media=>[media.id,media])),seen=new Set(),sources=[];
  for(const row of rows){
    if(seen.has(row.source_url))continue;seen.add(row.source_url);
    sources.push({id:row.id,jobId:row.job_id,sourcePostId:row.source_post_id,url:row.source_url,order:row.position,caption:row.caption,capturedAt:row.captured_at,importStatus:row.import_status,photos:photoIds(row).map(id=>files.get(id)).filter(media=>media?.kind==='photo').map(viewMedia),video:files.get(row.video_media_id)?.kind==='video'?viewMedia(files.get(row.video_media_id)):null});
    if(sources.length>=100)break;
  }
  return {sources,summary:{captured:sources.length,photos:sources.reduce((n,source)=>n+source.photos.length,0),videos:sources.filter(source=>source.video).length}};
}

/** Only this prospect's captured public Instagram sources may back its preview. */
export async function capturedProspectRows(env,prospect){
  if(!prospect.job_id||prospect.revoked_at||prospect.job_status==='cancelled')return {products:[],assets:new Map()};
  const rows=await all(env,'SELECT * FROM instagram_captured_posts WHERE shop_id=? AND job_id=? ORDER BY position,id LIMIT 100',prospect.shop_id,prospect.job_id);
  const assets=new Map((await all(env,'SELECT m.* FROM instagram_import_assets a JOIN media m ON m.id=a.media_id AND m.shop_id=? WHERE a.job_id=? AND a.ready=1',prospect.shop_id,prospect.job_id)).map(media=>[media.id,media]));
  return {products:rows.map(row=>({id:row.id,title:`Instagram source ${row.position+1}`,description:'Original captured post. Product grouping is not complete; open the source to see its original context.',category:'Instagram source',colour:'',photo_media_ids_json:row.photo_media_ids_json,photo_media_id:photoIds(row)[0]||null,reels_json:JSON.stringify([{url:row.source_url,...(row.video_media_id?{mediaId:row.video_media_id}:{})}]),video_media_id:row.video_media_id,reel_url:row.source_url})),assets};
}
