/** Persist source collection independently of AI product grouping. */
import { cleanCaption } from './caption.mjs';
import { intakeView, submitCatalogIntake } from './intake.mjs';
import { Buffer } from 'node:buffer';
import { productView, fail, strictObject, canonicalReelUrl } from './catalog-commands.mjs';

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
  try{await env.DB.batch(records.map(source=>env.DB.prepare("INSERT INTO instagram_captured_posts(id,shop_id,job_id,source_post_id,source_url,position,caption,photo_media_ids_json,video_media_id,input_hash,captured_at) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM instagram_import_jobs WHERE id=? AND claim_token=? AND status IN ('collecting','analyzing','applying','completed','failed')) AND (SELECT COUNT(*) FROM instagram_captured_posts WHERE job_id=?)<? ON CONFLICT(job_id,source_post_id) DO NOTHING").bind(source.id,job.shop_id,job.id,source.sourcePostId,source.url,source.position,cleanCaption(source.caption),JSON.stringify(source.photoMediaIds),source.videoMediaId,source.inputHash,date,job.id,input.claimToken,job.id,job.post_limit)));}catch(error){if(/unique constraint|constraint failed/i.test(String(error?.message)))fail(409,'A source URL or profile position is already captured.');throw error;}
  const saved=await all(env,'SELECT source_post_id,input_hash FROM instagram_captured_posts WHERE job_id=?',job.id),bySource=new Map(saved.map(row=>[row.source_post_id,row.input_hash]));
  if(records.some(source=>bySource.get(source.sourcePostId)!==source.inputHash))fail(409,'This capture changed or was cancelled before saving.');
  await env.DB.prepare("UPDATE instagram_import_jobs SET updated_at=? WHERE id=? AND claim_token=? AND status IN ('collecting','analyzing')").bind(now,job.id,input.claimToken).run();
  return Response.json({saved:records.length,totalCaptured:saved.length},{headers:{'cache-control':'private, no-store','x-content-type-options':'nosniff'}});
}

/** Replace a bad capture explicitly; immutable upload retries never overwrite media. */
export async function handleCapturedSourcePhotoRepair(request,env,jobId){
  if(request.method!=='POST'||!UUID.test(jobId||''))fail(404,'Import not found.');
  const input=await readBody(request);strictObject(input,['claimToken','sourcePostId','expectedPhotoMediaIds','photoMediaIds','expectedVideoMediaId','videoMediaId']);
  const validIds=value=>Array.isArray(value)&&value.length<=4&&new Set(value).size===value.length&&value.every(id=>UUID.test(id));
  const videoChange=Object.hasOwn(input,'videoMediaId'),expectedVideo=Object.hasOwn(input,'expectedVideoMediaId');
  const nullableId=value=>value===null||UUID.test(value||'');
  if(!UUID.test(input.claimToken||'')||!SOURCE.test(input.sourcePostId||'')||!validIds(input.expectedPhotoMediaIds)||!validIds(input.photoMediaIds)||videoChange!==expectedVideo||videoChange&&(!nullableId(input.videoMediaId)||!nullableId(input.expectedVideoMediaId)))fail(400,'Use one captured source and up to four replacement photos. Send both video fields when replacing or removing a video.');
  const liveJob=()=>first(env,"SELECT j.* FROM instagram_import_jobs j WHERE j.id=? AND j.claim_token=? AND j.status IN ('collecting','analyzing','applying','completed','failed') AND NOT EXISTS(SELECT 1 FROM outreach_prospects p WHERE p.shop_id=j.shop_id AND p.import_request_id=j.request_id AND p.revoked_at IS NOT NULL)",jobId,input.claimToken);
  const job=await liveJob();if(!job)fail(409,'This capture claim is no longer available.');
  const row=await first(env,'SELECT * FROM instagram_captured_posts WHERE job_id=? AND shop_id=? AND source_post_id=?',job.id,job.shop_id,input.sourcePostId);
  if(!row)fail(404,'Captured source not found.');
  const placeholders=input.photoMediaIds.map(()=>'?').join(',');
  const photoCheck=input.photoMediaIds.length?`(SELECT COUNT(DISTINCT a.media_id) FROM instagram_import_assets a JOIN media m ON m.id=a.media_id AND m.shop_id=? WHERE a.job_id=? AND a.ready=1 AND m.kind='photo' AND m.id IN (${placeholders}))=?`:'1=1';
  const photoArgs=input.photoMediaIds.length?[job.shop_id,job.id,...input.photoMediaIds,input.photoMediaIds.length]:[];
  const videoId=videoChange?input.videoMediaId:row.video_media_id;
  const videoCheck=videoChange&&videoId!==null?"EXISTS(SELECT 1 FROM instagram_import_assets a JOIN media m ON m.id=a.media_id AND m.shop_id=? WHERE a.job_id=? AND a.ready=1 AND m.kind='video' AND m.id=?)":'1=1';
  const videoArgs=videoChange&&videoId!==null?[job.shop_id,job.id,videoId]:[];
  if(!await first(env,`SELECT 1 AS ready WHERE ${photoCheck} AND ${videoCheck}`,...photoArgs,...videoArgs))fail(400,'Use ready media of the correct kind captured by this exact import.');
  const photoJSON=JSON.stringify(input.photoMediaIds),sameMedia=JSON.stringify(photoIds(row))===photoJSON&&row.video_media_id===videoId;
  if(!sameMedia&&(JSON.stringify(photoIds(row))!==JSON.stringify(input.expectedPhotoMediaIds)||videoChange&&row.video_media_id!==input.expectedVideoMediaId))fail(409,'The captured source media changed. Refresh before repairing it.');
  const source={sourcePostId:row.source_post_id,url:row.source_url,position:row.position,caption:row.caption,photoMediaIds:input.photoMediaIds,videoMediaId:videoId};
  const inputHash=await digest(JSON.stringify(source));
  // The source revision, its live claim and replacement assets are checked by
  // one statement, so cancellation, withdrawal or another repair fences it.
  if(!sameMedia)await env.DB.prepare(`UPDATE instagram_captured_posts SET photo_media_ids_json=?,video_media_id=?,input_hash=? WHERE id=? AND job_id=? AND shop_id=? AND input_hash=? AND photo_media_ids_json=? AND video_media_id IS ? AND EXISTS(SELECT 1 FROM instagram_import_jobs j WHERE j.id=? AND j.shop_id=? AND j.claim_token=? AND j.status IN ('collecting','analyzing','applying','completed','failed')) AND NOT EXISTS(SELECT 1 FROM outreach_prospects p WHERE p.shop_id=? AND p.import_request_id=? AND p.revoked_at IS NOT NULL) AND ${photoCheck} AND ${videoCheck}`).bind(photoJSON,videoId,inputHash,row.id,job.id,job.shop_id,row.input_hash,row.photo_media_ids_json,row.video_media_id,job.id,job.shop_id,input.claimToken,job.shop_id,job.request_id,...photoArgs,...videoArgs).run();
  const saved=await first(env,'SELECT photo_media_ids_json,video_media_id,input_hash FROM instagram_captured_posts WHERE id=? AND job_id=?',row.id,job.id);
  if(!await liveJob()||saved?.photo_media_ids_json!==photoJSON||saved?.video_media_id!==videoId||(!sameMedia&&saved?.input_hash!==inputHash))fail(409,'This capture changed or was withdrawn before the repair finished.');
  return Response.json({repaired:true,sourcePostId:row.source_post_id,photoMediaIds:input.photoMediaIds,...(videoChange?{videoMediaId:videoId}:{})},{headers:{'cache-control':'private, no-store','x-content-type-options':'nosniff'}});
}

/** Authenticated shop projection; raw source content is never an editing command. */
export async function listStoredInstagramSources(env,shop){
  const rows=await all(env,'SELECT c.*,j.status AS import_status FROM instagram_captured_posts c JOIN instagram_import_jobs j ON j.id=c.job_id AND j.shop_id=c.shop_id WHERE c.shop_id=? ORDER BY c.captured_at DESC,c.position,c.id LIMIT 300',shop.id);
  const files=new Map((await all(env,'SELECT * FROM media WHERE shop_id=?',shop.id)).map(media=>[media.id,media])),seen=new Set(),sources=[];
  for(const row of rows){
    if(seen.has(row.source_url))continue;seen.add(row.source_url);
    sources.push({id:row.id,jobId:row.job_id,sourcePostId:row.source_post_id,url:row.source_url,order:row.position,caption:cleanCaption(row.caption),capturedAt:row.captured_at,importStatus:row.import_status,photos:photoIds(row).map(id=>files.get(id)).filter(media=>media?.kind==='photo').map(viewMedia),video:files.get(row.video_media_id)?.kind==='video'?viewMedia(files.get(row.video_media_id)):null});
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

export async function draftFromCapture(env, repository, shop, captureId) {
  const row = await first(env, 'SELECT * FROM instagram_captured_posts WHERE shop_id=? AND id=?', shop.id, captureId);
  if (!row) fail(404, 'Saved post unavailable.');
  const shortcode = new URL(row.source_url).pathname.split('/')[2];
  const existing = await first(env,'SELECT * FROM catalog_sources WHERE shop_id=? AND source_kind=? AND source_key=?',shop.id,'instagram-reel',shortcode+':post');
  if (existing) {
    const product=await repository.getProduct(existing.product_id,shop.id);
    return {intake:intakeView(existing),product:await productView(product,repository),created:false};
  }
  const caption = cleanCaption(row.caption).replace(/[<>]/g, '').slice(0,2000);
  return submitCatalogIntake({repository,shop,data:{
    requestId:row.id,source:{kind:'instagram-reel',url:row.source_url},
    draft:{title:'Instagram post ' + (row.position+1),description:caption}
  },gallery:{photoMediaIds:photoIds(row),reels:[{url:row.source_url,...(row.video_media_id ? {mediaId:row.video_media_id} : {})}]}});
}
