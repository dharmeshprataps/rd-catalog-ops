import { draftFromCapture } from './instagram-captures.mjs';
/** Durable profile intake. Only the paired outbound Mac worker accesses Instagram. */
import { Buffer } from 'node:buffer';
import { CatalogError, canonicalReelUrl, fail, plain, strictObject, updateCatalogProduct } from './catalog-commands.mjs';
import { storedProductGallery } from './product-gallery.mjs';
import { createD1Repository } from './repository.mjs';
import { submitCatalogIntake, validateIntakeInput } from './intake.mjs';
import { validateMediaBytes } from './service.mjs';
import { provisionSeller } from './seller-bootstrap.mjs';
import { resolveSellerIdentity, createSellerInvite, assignSellerInvite, revokeSellerMembership } from './seller-auth.mjs';
import { resolveAccessibleShop } from './shop-access.mjs';
import { handleOutreachCommand, recordProspectProduct } from './outreach-prospects.mjs';
import { handleCapturedSourceUpload, handleCapturedSourcePhotoRepair } from './instagram-captures.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const ACTIVE=['queued','collecting','analyzing','applying'];
const PROCESSING=['collecting','analyzing'];
const MAX_ASSET=25*1024*1024, HEARTBEAT_TTL=45000, STALE_TTL=120000, APPLY_STALE=10*60*1000, DAY=86400000;
const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'private, no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
const hash=async(value)=>Buffer.from(await crypto.subtle.digest('SHA-256',typeof value==='string'?new TextEncoder().encode(value):value)).toString('hex');
const first=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).first();
const run=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).run();
const all=async(env,sql,...values)=>(await env.DB.prepare(sql).bind(...values).all()).results||[];
const changed=(value)=>Number(value?.meta?.changes||0);
const messageFor=(status)=>({queued:'Waiting for the Mac importer.',collecting:'Collecting accessible Instagram posts.',analyzing:'Analyzing garment images and grouping products.',applying:'Saving private drafts and their reviewed media.',completed:'Import finished. Review the private drafts before publishing.',failed:'Import stopped. Review the details and try again when ready.',cancelled:'Import cancelled. Any drafts already saved remain private.'}[status]||'Import status unavailable.');
const MEDIA_WARNING='Some source media could not be copied; original Instagram links remain available.';
const view=(job)=>({id:job.id,profileUrl:job.profile_url,profileHandle:job.profile_handle,limit:job.post_limit,status:job.status,stage:job.status,message:messageFor(job.status)+(job.status==='completed'&&job.error?` ${MEDIA_WARNING}`:''),collected:job.collected,analyzed:job.analyzed,total:job.total,created:job.created_count,reused:job.reused_count,createdAt:new Date(job.created_at).toISOString(),updatedAt:new Date(job.updated_at).toISOString(),error:job.status==='completed'?'':job.error||'',mediaWarning:job.status==='completed'&&job.error?MEDIA_WARNING:''});

export function instagramProfile(value){
  const text=plain(value,'profileUrl',500,{empty:false});let url;
  try{url=new URL(text);}catch{fail(400,'Paste a complete Instagram profile URL.');}
  const match=/^\/([A-Za-z0-9._]{1,30})\/?$/.exec(url.pathname);
  if(url.protocol!=='https:'||!['instagram.com','www.instagram.com'].includes(url.hostname)||url.username||url.password||url.port||!match||['p','reel','reels','tv','accounts','direct','explore','stories'].includes(match[1].toLowerCase()))fail(400,'Use an Instagram profile link, rather than a Reel or post link.');
  const handle=match[1].toLowerCase();return {handle,url:`https://www.instagram.com/${handle}/`};
}
async function identity(request,env,options){const user=await resolveSellerIdentity(request,env,options);if(!user)fail(401,'Sign in to import your collection.');return user;}
function sameOrigin(request){if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site')fail(403,'This request must come from this site.');}
async function bytes(request,max){
  const length=request.headers.get('content-length');if(length&&(!/^\d+$/.test(length)||Number(length)>max))fail(413,'The request is too large.');
  const reader=request.body?.getReader();if(!reader)return new Uint8Array();const chunks=[];let size=0;
  try{while(true){const{done,value}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();fail(413,'The request is too large.');}chunks.push(value);}}finally{reader.releaseLock();}
  return new Uint8Array(Buffer.concat(chunks,size));
}
async function body(request,max=16384){
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))fail(415,'Send JSON content.');
  let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await bytes(request,max)));}catch(error){if(error instanceof CatalogError)throw error;fail(400,'Invalid JSON.');}
  strictObject(value,Object.keys(value||{}));return value;
}
async function bridgeAuth(request,env){
  if(typeof env.TRYON_BRIDGE_SECRET!=='string'||!/^[A-Za-z0-9_-]{48,256}$/.test(env.TRYON_BRIDGE_SECRET))fail(503,'The private Mac importer has not been configured.');
  const left=await hash(request.headers.get('authorization')||''),right=await hash(`Bearer ${env.TRYON_BRIDGE_SECRET}`);let difference=0;for(let i=0;i<left.length;i++)difference|=left.charCodeAt(i)^right.charCodeAt(i);if(difference)fail(401,'Worker authentication required.');
}
async function capability(env,shop,now){
  const state=await first(env,"SELECT * FROM bridge_state WHERE id='instagram-import'");const configured=typeof env.TRYON_BRIDGE_SECRET==='string'&&env.TRYON_BRIDGE_SECRET.length>=48;
  const workerOnline=Boolean(state?.available&&now-state.heartbeat<HEARTBEAT_TTL&&state.heartbeat<=now+5000);
  return {available:configured&&workerOnline,approved:true,workerOnline,maxPosts:100,requiresApproval:false,reason:!configured?'The private Mac importer has not been configured.':!workerOnline?'The Mac importer is offline. Start it, then refresh.':'Instagram imports are ready. Your products will be saved as private drafts.'};
}
async function expire(env,now){
  await run(env,"UPDATE instagram_import_jobs SET status='failed',error='The Mac importer stopped responding. No automatic analysis retry was made.',apply_lock=NULL,updated_at=? WHERE (status IN ('collecting','analyzing') AND updated_at<?) OR (status='applying' AND COALESCE(apply_lock_at,updated_at)<?)",now,now-STALE_TTL,now-APPLY_STALE);
}
async function owned(env,id,shop){if(!UUID.test(id||''))fail(404,'Import not found.');const job=await first(env,'SELECT * FROM instagram_import_jobs WHERE id=? AND shop_id=?',id,shop.id);if(!job)fail(404,'Import not found.');return job;}
async function claimed(env,id,token,{applying=false}={}){
  if(!UUID.test(id||'')||!UUID.test(token||''))fail(400,'Invalid worker claim.');const job=await first(env,'SELECT * FROM instagram_import_jobs WHERE id=? AND claim_token=?',id,token);
  if(!job)fail(409,'This worker claim is no longer valid.');
  const shop=await first(env,'SELECT * FROM shops WHERE id=?',job.shop_id);if(!shop)fail(404,'The import shop no longer exists.');
  return {job,shop,active:(applying?[...PROCESSING,'applying']:PROCESSING).includes(job.status)};
}
async function submit(request,env,shop,user,now,inputOverride,{allowOffline=false,retryCapture=null}={}){
  const input=inputOverride??await body(request);strictObject(input,['profileUrl','limit','requestId']);if(!UUID.test(input.requestId||''))fail(400,'A valid import request ID is required.');
  const profile=instagramProfile(input.profileUrl),limit=input.limit??30;if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail(400,'Choose between 1 and 100 posts.');
  const inputHash=await hash(JSON.stringify(retryCapture ? [profile.url,limit,retryCapture.id] : [profile.url,limit])),requestId=input.requestId.toLowerCase();
  const existing=await first(env,'SELECT * FROM instagram_import_jobs WHERE shop_id=? AND request_id=?',shop.id,requestId);
  if(existing){if(existing.input_hash!==inputHash)fail(409,'This request ID already has different import inputs.');return json({job:view(existing),created:false});}
  const active=await first(env,"SELECT * FROM instagram_import_jobs WHERE shop_id=? AND status IN ('queued','collecting','analyzing','applying') ORDER BY created_at LIMIT 1",shop.id);
  if(active){if(active.profile_url!==profile.url || (active.retry_capture_id || null)!==(retryCapture?.id || null))fail(409,'Your shop already has an active import. Wait for it or cancel it first.');return json({job:view(active),created:false});}
  const ready=await capability(env,shop,now);if(!ready.available&&!allowOffline)fail(503,ready.reason);
  const id=crypto.randomUUID();
  await run(env,"INSERT INTO instagram_import_jobs(id,shop_id,user_id,request_id,input_hash,retry_capture_id,profile_url,profile_handle,post_limit,status,created_at,updated_at) SELECT ?,?,?,?,?,?,?,?,?,'queued',?,? WHERE (SELECT COUNT(*) FROM instagram_import_jobs WHERE shop_id=? AND created_at>?)<2 AND (SELECT COUNT(*) FROM instagram_import_jobs WHERE status='queued')<100 ON CONFLICT(user_id,request_id) DO NOTHING",id,shop.id,user,requestId,inputHash,retryCapture?.id || null,profile.url,profile.handle,limit,now,now,shop.id,now-DAY);
  const saved=await first(env,'SELECT * FROM instagram_import_jobs WHERE shop_id=? AND request_id=?',shop.id,requestId);
  if(!saved)fail(429,'The importer is busy or its daily limit has been reached. Try later.');if(saved.input_hash!==inputHash)fail(409,'This request ID already has different import inputs.');
  return json({job:view(saved),created:saved.id===id},saved.id===id?201:200);
}

function validatePlan(data,job){
  strictObject(data,['claimToken','plan','assets','mediaWarning']);if(data.mediaWarning!==undefined&&typeof data.mediaWarning!=='boolean')fail(400,'Invalid media warning.');const plan=data.plan;
  strictObject(plan,['schema','version','batchId','shopSlug','requiresOwnerReview','commercialFacts','media','requests','provenance']);
  if(Buffer.byteLength(JSON.stringify(plan),'utf8')>2*1024*1024)fail(413,'The completed import plan is too large.');
  if(plan.schema!=='rdai.instagram-intake-plan'||plan.version!==1||plan.requiresOwnerReview!==true||plan.commercialFacts!=='unconfirmed'||plan.media!=='source-links-only; upload and review covers separately'||!Array.isArray(plan.requests)||plan.requests.length<1||plan.requests.length>400)fail(400,'Use a completed, bounded Instagram intake plan.');
  const ids=new Set(),sources=new Set();for(const entry of plan.requests){const input=validateIntakeInput(entry);if(ids.has(input.requestId)||sources.has(input.sourceKey))fail(400,'The import plan contains duplicate product identities.');ids.add(input.requestId);sources.add(input.sourceKey);}
  const assets=data.assets??[];if(!Array.isArray(assets)||assets.length>plan.requests.length)fail(400,'Invalid import media bindings.');
  const bindingIds=new Set();for(const entry of assets){
    strictObject(entry,['requestId','photoMediaId','videoMediaId','photoMediaIds','coverMediaId','reels']);
    if(!UUID.test(entry.requestId||'')||!ids.has(entry.requestId.toLowerCase())||bindingIds.has(entry.requestId.toLowerCase()))fail(400,'Invalid import media request.');bindingIds.add(entry.requestId.toLowerCase());
    const gallery=['photoMediaIds','coverMediaId','reels'].some(key=>Object.hasOwn(entry,key));
    if(gallery){
      if(Object.hasOwn(entry,'photoMediaId')||Object.hasOwn(entry,'videoMediaId'))fail(400,'Use either gallery or legacy media bindings.');
      if(!Array.isArray(entry.photoMediaIds)||entry.photoMediaIds.length>24||entry.photoMediaIds.some(value=>!UUID.test(value||''))||new Set(entry.photoMediaIds).size!==entry.photoMediaIds.length)fail(400,'Invalid import photo gallery.');
      if(entry.coverMediaId!==null&&(!UUID.test(entry.coverMediaId||'')||!entry.photoMediaIds.includes(entry.coverMediaId)))fail(400,'Choose an imported photo for the cover.');
      if(!Array.isArray(entry.reels)||entry.reels.length>12)fail(400,'Invalid import Reel gallery.');
      const videos=new Set(),urls=new Set();for(const reel of entry.reels){
        strictObject(reel,['mediaId','url']);
        if(!reel.mediaId&&!reel.url)fail(400,'An imported Reel needs media or an original source link.');
        if(reel.mediaId!==undefined){if(!UUID.test(reel.mediaId||'')||videos.has(reel.mediaId))fail(400,'Invalid or duplicate import video.');videos.add(reel.mediaId);}
        if(reel.url!==undefined){const url=canonicalReelUrl(reel.url);if(!url||urls.has(url))fail(400,'Invalid or duplicate import Reel link.');urls.add(url);}
      }
    }else for(const key of ['photoMediaId','videoMediaId'])if(entry[key]!==undefined&&!UUID.test(entry[key]||''))fail(400,'Invalid import media reference.');
  }
  return {plan,assets};
}
async function complete(request,env,id,now,options){
  const data=await body(request,3*1024*1024),state=await claimed(env,id,data.claimToken,{applying:true});
  if(state.job.status==='completed')return json({job:view(state.job),cancelled:false,pending:false});if(!state.active)return json({job:view(state.job),cancelled:true,pending:false});
  const {plan,assets}=validatePlan(data,state.job);if(plan.shopSlug&&plan.shopSlug!==state.shop.slug)fail(400,'This plan belongs to another shop.');
  const resultHash=await hash(JSON.stringify({plan,assets,mediaWarning:data.mediaWarning===true}));if(state.job.result_hash&&state.job.result_hash!==resultHash)fail(409,'The submitted import result changed.');
  // Validate all referenced objects before creating any products, and require
  // receipts owned by this exact job, not merely some media owned by the seller.
  const readyAssets=new Map((await all(env,'SELECT m.* FROM instagram_import_assets a JOIN media m ON m.id=a.media_id WHERE a.job_id=? AND a.ready=1',id)).map(asset=>[asset.id,asset]));
  for(const entry of assets){
    const references=[...(entry.photoMediaIds||[]).map(mediaId=>[mediaId,'photo']),...(entry.reels||[]).filter(reel=>reel.mediaId).map(reel=>[reel.mediaId,'video']),...[['photoMediaId','photo'],['videoMediaId','video']].filter(([key])=>entry[key]).map(([key,kind])=>[entry[key],kind])];
    for(const [mediaId,kind]of references){const asset=readyAssets.get(mediaId);if(!asset||asset.shop_id!==state.shop.id||asset.kind!==kind)fail(400,'Import media is missing, incomplete or belongs to another job.');}
  }
  const applyLock=crypto.randomUUID();
  // Never steal an in-flight completion lock. A request that really died is
  // failed by the bounded stale-job sweep; a fresh import can reuse its drafts.
  const lock=await first(env,"UPDATE instagram_import_jobs SET status='applying',result_hash=?,total=?,apply_lock=?,apply_lock_at=?,updated_at=? WHERE id=? AND claim_token=? AND status IN ('collecting','analyzing','applying') AND (result_hash IS NULL OR result_hash=?) AND apply_lock IS NULL RETURNING *",resultHash,plan.requests.length,applyLock,now,now,id,data.claimToken,resultHash);
  if(!lock){const current=await first(env,'SELECT * FROM instagram_import_jobs WHERE id=?',id);return json({job:view(current),cancelled:current.status==='cancelled',pending:current.status==='applying'});}
  const repository=options.repository??createD1Repository(env.DB);let created=lock.created_count,reused=lock.reused_count,index=lock.next_index;
  try{
    for(;index<Math.min(lock.next_index+2,plan.requests.length);index++){
      const currentTime=Number(new Date(options.now?.()??Date.now()));
      const lease=await first(env,"UPDATE instagram_import_jobs SET apply_lock_at=?,updated_at=? WHERE id=? AND apply_lock=? AND status='applying' RETURNING id",currentTime,currentTime,id,applyLock);
      if(!lease)fail(409,'This result is already being saved by another request.');
      const entry=plan.requests[index],input=validateIntakeInput(entry);
      if(state.job.retry_capture_id && index===0) {
        const saved=await draftFromCapture(env,repository,state.shop,state.job.retry_capture_id);
        const product=saved.product;
        if(product.status==='draft' && saved.intake.sourceUrl===input.sourceUrl) {
          const fields=Object.fromEntries(['colour','category','work','description','title'].filter(key=>input.draft[key] && (!product[key] || (key==='title' && /^Instagram post \d+$/.test(product.title)))).map(key=>[key,input.draft[key]]));
          if(Object.keys(fields).length) await updateCatalogProduct({repository,shop:state.shop,id:product.id,data:{...fields,version:product.version}});
        }
        reused++;
        await run(env,"UPDATE instagram_import_jobs SET next_index=?,reused_count=?,updated_at=? WHERE id=? AND apply_lock=? AND status='applying'",index+1,reused,now,id,applyLock);
        continue;
      }
      const result=await submitCatalogIntake({repository,shop:state.shop,data:entry,now:()=>new Date(now)});
      const source=await first(env,'SELECT * FROM catalog_sources WHERE id=? AND shop_id=?',result.intake.id,state.shop.id);
      // A lost response after a canonical write can safely recover attribution.
      const ours=result.created||(source?.request_id===input.requestId&&Date.parse(source.created_at)>=lock.created_at);
      const binding=assets.find(asset=>asset.requestId.toLowerCase()===input.requestId);
      if(ours&&binding){
        const product=await repository.getProduct(result.product.id,state.shop.id);
        const currentGallery=product&&storedProductGallery(product);
        if(product?.version===1&&product.status==='draft'&&!currentGallery.photoMediaIds.length&&!currentGallery.reels.some(reel=>reel.mediaId)){
          const gallery=Object.hasOwn(binding,'photoMediaIds')?{photoMediaIds:binding.photoMediaIds,coverMediaId:binding.coverMediaId,reels:binding.reels}:{...binding.photoMediaId?{photoMediaId:binding.photoMediaId}:{},...binding.videoMediaId?{videoMediaId:binding.videoMediaId}:{}};
          await updateCatalogProduct({repository,shop:state.shop,id:product.id,data:{version:1,...gallery},now:()=>new Date(now)}).catch(error=>{if(error?.status!==409)throw error;});
        }
      }
      if(ours)created++;else reused++;
      await recordProspectProduct(env,state.job.id,result.product.id,source?.id);
      if(!changed(await run(env,'UPDATE instagram_import_jobs SET next_index=?,created_count=?,reused_count=?,updated_at=? WHERE id=? AND apply_lock=? AND status=\'applying\'',index+1,created,reused,now,id,applyLock)))fail(409,'This result is already being saved by another request.');
    }
    const done=index>=plan.requests.length;
    await run(env,"UPDATE instagram_import_jobs SET status=?,error=?,apply_lock=NULL,apply_lock_at=NULL,updated_at=? WHERE id=? AND apply_lock=?",done?'completed':'applying',done&&data.mediaWarning?MEDIA_WARNING:null,now,id,applyLock);
    const job=await first(env,'SELECT * FROM instagram_import_jobs WHERE id=?',id);return json({job:view(job),cancelled:false,pending:!done});
  }catch(error){
    await run(env,"UPDATE instagram_import_jobs SET status='failed',error='Some private drafts may have been saved. Review your collection before starting another import.',apply_lock=NULL,updated_at=? WHERE id=? AND apply_lock=?",now,id,applyLock);throw error;
  }
}

async function assetUpload(request,env,id,now){
  if(!/^multipart\/form-data\s*;/i.test(request.headers.get('content-type')||''))fail(415,'Upload an import asset using multipart form data.');if(!env.BUCKET?.put)fail(503,'Media storage is unavailable.');
  const raw=await bytes(request,MAX_ASSET+65536);let form;try{form=await new Response(raw,{headers:{'content-type':request.headers.get('content-type')}}).formData();}catch{fail(400,'Invalid import asset upload.');}
  const entries=[...form.entries()],capture=form.get('purpose')==='source-capture';if((capture?![4,5].includes(entries.length):![3,4].includes(entries.length))||entries.some(([key])=>!['claimToken','assetKey','file','photoOrigin',...(capture?['purpose']:[])].includes(key))||new Set(entries.map(([key])=>key)).size!==entries.length)fail(400,'Send one claim token, asset key and file, plus photo provenance where required.');
  const token=form.get('claimToken'),assetKey=form.get('assetKey'),file=form.get('file');if(!UUID.test(assetKey||'')||!file||typeof file==='string')fail(400,'Invalid import asset.');
  const state=await claimed(env,id,token);if(!state.active&&!(capture&&state.job.status==='failed'))return json({cancelled:true},409);
  const data=new Uint8Array(await file.arrayBuffer()),type=validateMediaBytes(data),contentHash=await hash(data);
  if(type.kind==='photo'&&!['instagram-rendered-media','instagram-decoded-video-frame'].includes(form.get('photoOrigin')))fail(400,'Source photos must come from downloaded Instagram media or decoded video frames; browser screenshots are not accepted.');
  if(type.kind!=='photo'&&form.has('photoOrigin'))fail(400,'Photo provenance belongs only to captured photos.');
  let receipt=await first(env,'SELECT a.*,m.object_key,m.mime_type,m.byte_size,m.kind FROM instagram_import_assets a JOIN media m ON m.id=a.media_id WHERE a.job_id=? AND a.asset_key=?',id,assetKey);
  if(receipt&&receipt.content_hash!==contentHash)fail(409,'This asset key already contains different media.');
  if(!receipt){
    const mediaId=crypto.randomUUID(),key=`instagram-import/${id}/${mediaId}`,assetId=crypto.randomUUID();
    const allowed=capture?"'collecting','analyzing','failed'":"'collecting','analyzing'";
    const insert=env.DB.prepare(`INSERT INTO media(id,shop_id,object_key,mime_type,byte_size,kind,created_at) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM instagram_import_jobs WHERE id=? AND claim_token=? AND status IN (${allowed})) AND NOT EXISTS(SELECT 1 FROM instagram_import_assets WHERE job_id=? AND asset_key=?) AND (SELECT COUNT(*) FROM media WHERE shop_id=?)<100 AND (SELECT COALESCE(SUM(byte_size),0) FROM media WHERE shop_id=?)+?<=262144000`).bind(mediaId,state.shop.id,key,type.mime,data.length,type.kind,new Date(now).toISOString(),id,token,id,assetKey,state.shop.id,state.shop.id,data.length);
    const link=env.DB.prepare('INSERT INTO instagram_import_assets(id,job_id,asset_key,media_id,content_hash,ready,created_at) SELECT ?,?,?,?,?,0,? WHERE EXISTS(SELECT 1 FROM media WHERE id=?) ON CONFLICT(job_id,asset_key) DO NOTHING').bind(assetId,id,assetKey,mediaId,contentHash,now,mediaId);
    await env.DB.batch([insert,link]);
    receipt=await first(env,'SELECT a.*,m.object_key,m.mime_type,m.byte_size,m.kind FROM instagram_import_assets a JOIN media m ON m.id=a.media_id WHERE a.job_id=? AND a.asset_key=?',id,assetKey);
    if(!receipt)fail(429,'Your shop has reached its media storage limit.');if(receipt.content_hash!==contentHash)fail(409,'This asset key already contains different media.');
  }
  if(!receipt.ready){
    // Durable media/object receipt precedes PUT. A cancelled in-flight write is
    // always private, has a known object key and is never attached to a product.
    await env.BUCKET.put(receipt.object_key,data,{httpMetadata:{contentType:receipt.mime_type}});
    const live=await claimed(env,id,token);if(!live.active&&!(capture&&live.job.status==='failed'))return json({cancelled:true},409);
    await run(env,'UPDATE instagram_import_assets SET ready=1 WHERE id=?',receipt.id);
    if(capture)await run(env,"UPDATE instagram_import_jobs SET updated_at=? WHERE id=? AND claim_token=? AND status IN ('collecting','analyzing')",now,id,token);
  }
  return json({media:{id:receipt.media_id,url:`/api/platform/media/${receipt.media_id}`,mimeType:receipt.mime_type,size:receipt.byte_size,kind:receipt.kind}});
}

async function worker(request,env,path,now,options){
  await bridgeAuth(request,env);if(request.method!=='POST')fail(405,'Use POST for worker commands.');
  if(path==='seller-invite')return json(await createSellerInvite({env,data:await body(request),now:()=>now}));
  if(path==='seller-invite/assign')return json(await assignSellerInvite({env,data:await body(request),now:()=>now}));
  if(path==='seller-invite/revoke')return json(await revokeSellerMembership({env,data:await body(request),now:()=>now}));
  if(path.startsWith('prospects/')){await expire(env,now);return handleOutreachCommand({env,path:path.slice(10),data:await body(request),now,parseProfile:instagramProfile,submit:async(shop,input)=>submit(request,env,shop,shop.owner_user_id,now,input,{allowOffline:true})});}
  if(path==='provision'){
    const data=await body(request);strictObject(data,['ownerEmail','name','slug','instagramHandle']);
    return json(await provisionSeller({env,data,now:()=>now}));
  }
  if(path==='start'){
    const data=await body(request);strictObject(data,['shopSlug','profileUrl','limit','requestId']);
    const shop=await first(env,'SELECT * FROM shops WHERE slug=?',data.shopSlug);if(!shop)fail(404,'Create the shop first.');
    return await submit(request,env,shop,shop.owner_user_id,now,{profileUrl:data.profileUrl,limit:data.limit,requestId:data.requestId});
  }
  if(path==='heartbeat'){
    const data=await body(request);strictObject(data,['available','reason']);if(typeof data.available!=='boolean')fail(400,'Report worker readiness.');
    await run(env,"INSERT INTO bridge_state(id,heartbeat,available,reason) VALUES('instagram-import',?,?,?) ON CONFLICT(id) DO UPDATE SET heartbeat=excluded.heartbeat,available=excluded.available,reason=excluded.reason",now,data.available?1:0,data.available?'The Mac importer is ready.':'The Mac importer is unavailable.');return json({ok:true});
  }
  if(path==='claim' || path==='claim-with-source-retry'){
    const data=await body(request);strictObject(data,[]);await expire(env,now);
    const queued=await first(env,"SELECT j.*,s.slug FROM instagram_import_jobs j JOIN shops s ON s.id=j.shop_id WHERE j.status='queued' AND (j.retry_capture_id IS NULL OR ?=1) ORDER BY j.created_at,j.id LIMIT 1",path==='claim-with-source-retry'?1:0);if(!queued)return json({job:null});
    const claimToken=crypto.randomUUID(),job=await first(env,"UPDATE instagram_import_jobs SET status='collecting',claim_token=?,started_at=?,updated_at=? WHERE id=? AND status='queued' AND NOT EXISTS(SELECT 1 FROM instagram_import_jobs WHERE status IN ('collecting','analyzing','applying')) AND (SELECT COUNT(*) FROM instagram_import_jobs WHERE started_at>?)<5 RETURNING *",claimToken,now,now,queued.id,now-DAY);
    const capture = job?.retry_capture_id ? await first(env,'SELECT job_id, source_url FROM instagram_captured_posts WHERE shop_id=? AND id=?',job.shop_id,job.retry_capture_id) : null;
    return json({job:job?{id:job.id,requestId:job.request_id,claimToken,...(capture ? {retry:{jobId:capture.job_id,url:capture.source_url}} : {}),shopSlug:queued.slug,profileUrl:job.profile_url,limit:job.post_limit}:null});
  }
  const match=/^jobs\/([^/]+)\/(progress|assets|sources|sources\/repair|complete|fail)$/.exec(path);if(!match)fail(404,'Worker command not found.');
  const [,id,action]=match;if(action==='assets')return assetUpload(request,env,id,now);if(action==='sources')return handleCapturedSourceUpload(request,env,id,now);if(action==='sources/repair')return handleCapturedSourcePhotoRepair(request,env,id);if(action==='complete')return complete(request,env,id,now,options);
  const data=await body(request);strictObject(data,action==='progress'?['claimToken','stage','collected','analyzed','total','message']:['claimToken','error']);const state=await claimed(env,id,data.claimToken,{applying:true});
  if(!state.active)return json({job:view(state.job),cancelled:true});
  if(action==='fail'){
    if(state.job.status==='applying')fail(409,'The import is already saving its drafts.');
    const reason={ 'instagram-login-required':'Sign in to Instagram in the Mac importer, then start a new import.','private-profile':'This profile is private or unavailable to the importer.','rate-limited':'Instagram limited collection. Try again later.','analysis-failed':'Garment analysis could not finish. No automatic analysis retry was made.','worker-interrupted':'The Mac importer was interrupted. No automatic analysis retry was made.','upload-failed':'Media could not be transferred. Review any existing private drafts before retrying.' }[data.error]||'The import could not finish. No automatic analysis retry was made.';
    await run(env,"UPDATE instagram_import_jobs SET status='failed',error=?,updated_at=? WHERE id=? AND claim_token=? AND status IN ('collecting','analyzing')",reason,now,id,data.claimToken);return json({job:view(await first(env,'SELECT * FROM instagram_import_jobs WHERE id=?',id)),cancelled:false});
  }
  if(data.stage!==undefined&&!PROCESSING.includes(data.stage))fail(400,'Invalid import progress stage.');
  for(const key of ['collected','analyzed','total'])if(data[key]!==undefined&&(!Number.isSafeInteger(data[key])||data[key]<0||data[key]>(key==='total'?400:100)))fail(400,'Invalid import progress count.');
  await run(env,"UPDATE instagram_import_jobs SET status=CASE WHEN status='applying' THEN status WHEN status='analyzing' THEN status ELSE ? END,collected=MAX(collected,?),analyzed=MAX(analyzed,?),total=MAX(total,?),updated_at=? WHERE id=? AND claim_token=? AND status IN ('collecting','analyzing','applying')",data.stage||state.job.status,data.collected??0,data.analyzed??0,data.total??0,now,id,data.claimToken);return json({cancelled:false});
}

export async function handleInstagramImportRequest(request,env={},options={}){
  try{
    const path=new URL(request.url).pathname.replace(/^\/api\/platform\/instagram-imports\/?/,'').replace(/\/$/,''),now=Number(new Date(options.now?.()??Date.now()));
    if(path.startsWith('bridge/'))return await worker(request,env,path.slice(7),now,options);
    const user=await identity(request,env,options);if(!['GET','HEAD'].includes(request.method))sameOrigin(request);
    const repository=options.repository??createD1Repository(env.DB),shop=await resolveAccessibleShop(request,env,repository,{...options,user});if(!shop)fail(404,'Create your shop first.');await expire(env,now);
    if(path===''&&request.method==='GET')return json({jobs:(await all(env,'SELECT * FROM instagram_import_jobs WHERE shop_id=? ORDER BY created_at DESC,id LIMIT 20',shop.id)).map(view),capability:await capability(env,shop,now)});
    if(path===''&&request.method==='POST')return await submit(request,env,shop,user.id,now);
    const retry = /^retry-source\/([a-f0-9-]{36})$/i.exec(path);
    if (retry && request.method==='POST') {
      const data=await body(request); strictObject(data,['requestId']);
      const capture=await first(env,'SELECT c.id,j.profile_url FROM instagram_captured_posts c JOIN instagram_import_jobs j ON c.job_id=j.id AND c.shop_id=j.shop_id WHERE c.shop_id=? AND c.id=?',shop.id,retry[1]);
      if (!capture) fail(404,'Saved post unavailable.');
      return submit(request,env,shop,user.id,now,{profileUrl:capture.profile_url,limit:1,requestId:data.requestId},{retryCapture:capture});
    }
    const route=/^([^/]+)(?:\/(cancel))?$/.exec(path);if(!route)fail(404,'Import not found.');let job=await owned(env,route[1],shop);
    if(!route[2]&&request.method==='GET')return json({job:view(job)});
    if(route[2]==='cancel'&&request.method==='POST'){
      const data=await body(request);strictObject(data,[]);if(job.status==='applying')fail(409,'This import is finishing its private drafts. Wait for completion.');
      if(ACTIVE.includes(job.status))await run(env,"UPDATE instagram_import_jobs SET status='cancelled',updated_at=? WHERE id=? AND shop_id=? AND status IN ('queued','collecting','analyzing')",now,job.id,shop.id);
      job=await owned(env,job.id,shop);return json({job:view(job)});
    }
    fail(405,'This import action is unavailable.');
  }catch(error){return json({error:error instanceof CatalogError?error.message:'The import service is temporarily unavailable. Please try again.'},error instanceof CatalogError?error.status:503);}
}
