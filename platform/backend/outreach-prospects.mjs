/** Operator-prepared outreach samples are separate from seller publication. */
import { fail, plain, strictObject, canonicalReelUrl } from './catalog-commands.mjs';
import { storedProductGallery, coverFirstPhotoIds } from './product-gallery.mjs';
import { capturedProspectRows } from './instagram-captures.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TOKEN=/^[a-f0-9]{64}$/;
const first=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).first();
const all=async(env,sql,...values)=>(await env.DB.prepare(sql).bind(...values).all()).results||[];
const run=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).run();
const stamp=now=>new Date(now).toISOString();
const clean=(value,max=2000)=>String(value??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,' ').trim().slice(0,max);
const response=(value,status=200,method='GET')=>new Response(method==='HEAD'?null:JSON.stringify(value),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-robots-tag':'noindex, nofollow'}});
const SELECT="SELECT p.*,s.slug,s.name,s.owner_user_id,j.id AS job_id,j.status AS job_status,j.post_limit,j.collected,j.analyzed,j.total,j.created_count,j.reused_count,j.error AS job_error,j.updated_at AS job_updated_at FROM outreach_prospects p JOIN shops s ON s.id=p.shop_id LEFT JOIN instagram_import_jobs j ON j.shop_id=p.shop_id AND j.request_id=p.import_request_id";
const state=row=>row.revoked_at?'revoked':row.job_status==='completed'?'ready':['failed','cancelled'].includes(row.job_status)?row.job_status:'preparing';
const view=row=>({id:row.id,profileHandle:row.profile_handle,profileUrl:row.profile_url,shopSlug:row.slug,previewToken:row.preview_token,previewPath:`/preview/${row.preview_token}`,sellerPath:`/seller/${row.slug}`,status:state(row),job:row.job_id?{id:row.job_id,status:row.job_status,limit:row.post_limit,collected:row.collected,analyzed:row.analyzed,total:row.total,created:row.created_count,reused:row.reused_count,error:row.job_error||''}:null,createdAt:stamp(row.created_at),updatedAt:stamp(row.job_updated_at??row.updated_at)});

export async function handleOutreachCommand({env,path,data,now,parseProfile,submit}){
  if(path==='list'){
    strictObject(data,[]);
    return response({prospects:(await all(env,`${SELECT} ORDER BY p.created_at DESC,p.id LIMIT 100`)).map(view)});
  }
  if(path==='status'){
    strictObject(data,['prospectId']);if(!UUID.test(data.prospectId||''))fail(400,'Use a valid prospect ID.');
    const row=await first(env,`${SELECT} WHERE p.id=?`,data.prospectId);if(!row)fail(404,'Prospect not found.');
    return response({prospect:view(row)});
  }
  if(path!=='prepare')fail(404,'Prospect command not found.');
  strictObject(data,['profileUrl','requestId']);
  if(data.requestId!==undefined&&!UUID.test(data.requestId||''))fail(400,'Use a valid prospect request ID.');
  const profile=parseProfile(data.profileUrl);
  let row=await first(env,`${SELECT} WHERE p.profile_handle=?`,profile.handle),created=false;
  if(!row){
    const id=crypto.randomUUID(),shopId=crypto.randomUUID(),placeholder=`prospect:${id}`,requestId=data.requestId?.toLowerCase()||crypto.randomUUID();
    const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
    const slug=`prospect-${profile.handle.replace(/[^a-z0-9]/g,'-')}-${id.slice(0,8)}`,date=stamp(now);
    // Both records are created atomically. A raced normalized handle never
    // leaves an unassigned shop, nor adopts an existing seller's shop address.
    await env.DB.batch([
      env.DB.prepare("INSERT INTO shops(id,owner_user_id,slug,name,instagram_handle,whatsapp_number,description,created_at,updated_at) SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM outreach_prospects WHERE profile_handle=?) AND (SELECT COUNT(*) FROM instagram_import_jobs WHERE status='queued')<100").bind(shopId,placeholder,slug,`@${profile.handle} — sample catalogue`,profile.handle,'','Independent outreach sample. Product details are unconfirmed.',date,date,profile.handle),
      env.DB.prepare('INSERT INTO outreach_prospects(id,profile_handle,profile_url,shop_id,placeholder_owner_id,import_request_id,preview_token,created_at,updated_at) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shops WHERE id=? AND owner_user_id=?)').bind(id,profile.handle,profile.url,shopId,placeholder,requestId,token,now,now,shopId,placeholder)
    ]);
    row=await first(env,`${SELECT} WHERE p.profile_handle=?`,profile.handle);if(!row)fail(429,'The preparation queue is full. Try again after a batch finishes.');created=row.id===id;
  }
  if(row.revoked_at||row.owner_user_id!==row.placeholder_owner_id)fail(409,'This sample has been withdrawn or handed over.');
  if(!row.job_id){
    const shop=await first(env,'SELECT * FROM shops WHERE id=?',row.shop_id);
    // The stable request survives offline preparation and network retries.
    const queued=await submit(shop,{profileUrl:row.profile_url,limit:30,requestId:row.import_request_id});
    if(!queued.ok)return queued;
    row=await first(env,`${SELECT} WHERE p.id=?`,row.id);
  }
  return response({prospect:view(row),created},created?201:200);
}

/** Completion writes membership, never publication or a fabricated seller fact. */
export async function recordProspectProduct(env,jobId,productId,sourceId){
  if(!sourceId)return;
  await run(env,"INSERT OR IGNORE INTO outreach_prospect_products(prospect_id,product_id,source_id,snapshot_json) SELECT p.id,?,?,json_object('id',g.id,'title',g.title,'description',g.description,'colour',g.colour,'category',g.category,'photo_media_id',g.photo_media_id,'video_media_id',g.video_media_id,'reel_url',g.reel_url,'photo_media_ids_json',g.photo_media_ids_json,'reels_json',g.reels_json) FROM outreach_prospects p JOIN instagram_import_jobs j ON j.shop_id=p.shop_id AND j.request_id=p.import_request_id JOIN catalog_sources c ON c.id=? AND c.shop_id=p.shop_id AND c.product_id=? JOIN products g ON g.id=c.product_id AND g.shop_id=p.shop_id WHERE j.id=? AND p.revoked_at IS NULL",productId,sourceId,sourceId,productId,jobId);
}

function info(row){
  const status=state(row);
  if(status==='ready')return 'Independent sample prepared from Instagram. Product descriptions are AI observations; price, sizes, fabric and availability are unconfirmed.';
  if(status==='failed')return 'Product grouping could not finish. Any captured Instagram posts below are saved in the database and remain available as original source content.';
  if(status==='cancelled')return 'Preparation of this sample was cancelled.';
  return 'This sample catalogue is being prepared from up to 30 accessible Instagram posts. Check back after preparation finishes.';
}
function product(row,token,assets){
  const url=id=>`/api/storefront/v1/previews/${token}/media/${id}`;
  const photos=coverFirstPhotoIds(row).filter(id=>assets.get(id)?.kind==='photo').map(id=>({url:url(id)}));
  const reels=storedProductGallery(row).reels.flatMap(entry=>{
    let source='';try{source=canonicalReelUrl(entry.url);}catch{/* Discard corrupt source references. */}
    const media=assets.get(entry.mediaId)?.kind==='video'?url(entry.mediaId):'';
    return source||media?[{...(source?{url:source}:{}),...(media?{mediaUrl:media}:{}),mixedProducts:false}]:[];
  });
  return {id:row.id,title:clean(row.title,160),description:clean(row.description),price:'',sizes:'',fabric:'',work:'',availability:'',design:{category:clean(row.category),colour:clean(row.colour),silhouette:clean(row.description),neckline:'',sleeves:'',embroidery:'',motifPlacement:'',hem:'',dupattas:'',uncertainties:['AI observations are not seller-confirmed product facts.']},photos,reels};
}
async function sample(env,token){
  if(!TOKEN.test(token||''))fail(404,'Sample not found.');
  const row=await first(env,`${SELECT} WHERE p.preview_token=?`,token);
  if(!row||row.revoked_at||row.owner_user_id!==row.placeholder_owner_id)fail(404,'Sample not found.');
  return row;
}
async function members(env,row){
  if(row.job_status!=='completed')return capturedProspectRows(env,row);
  const records=await all(env,'SELECT m.product_id,m.snapshot_json FROM outreach_prospect_products m JOIN catalog_sources c ON c.id=m.source_id AND c.product_id=m.product_id AND c.shop_id=? WHERE m.prospect_id=? ORDER BY m.product_id LIMIT 121',row.shop_id,row.id);
  if(records.length>120)fail(503,'This sample exceeds its supported product limit.');
  const products=records.map(record=>{try{const value=JSON.parse(record.snapshot_json);if(value?.id===record.product_id)return value;}catch{}fail(503,'This sample snapshot is unavailable.');});
  const assets=new Map((await all(env,'SELECT m.* FROM instagram_import_assets a JOIN media m ON m.id=a.media_id AND m.shop_id=? WHERE a.job_id=? AND a.ready=1',row.shop_id,row.job_id)).map(asset=>[asset.id,asset]));
  return {products,assets};
}
function range(header,size){
  if(!header)return null;const match=/^bytes=(\d*)-(\d*)$/.exec(header);if(!match||!match[1]&&!match[2])return false;
  const start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2])),end=match[1]?(match[2]?Number(match[2]):size-1):size-1;
  return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&start<size&&start<=end&&(Boolean(match[1])||Number(match[2])>0)?{offset:start,length:Math.min(end,size-1)-start+1}:false;
}
export async function handleProspectPreview(request,env={}){
  try{
    if(!['GET','HEAD'].includes(request.method))return response({error:'Samples are read-only.'},405);
    const match=/^\/api\/storefront\/v1\/previews\/([a-f0-9]{64})(?:\/media\/([a-f0-9-]{36}))?\/?$/.exec(new URL(request.url).pathname);
    if(!match)fail(404,'Sample not found.');
    const [,token,mediaId]=match,row=await sample(env,token),content=await members(env,row);
    if(mediaId){
      if(!UUID.test(mediaId))fail(404,'Media not found.');
      const media=content.assets.get(mediaId);
      const included=media&&content.products.some(item=>{const gallery=storedProductGallery(item);return gallery.photoMediaIds.includes(mediaId)||gallery.reels.some(reel=>reel.mediaId===mediaId);});
      if(!included)fail(404,'Media not found.');
      if(!env.BUCKET?.get)fail(503,'Sample media is unavailable.');
      const requested=range(request.headers.get('range'),media.byte_size),headers={'content-type':media.mime_type,'x-content-type-options':'nosniff','cache-control':'private, no-store','referrer-policy':'no-referrer','x-robots-tag':'noindex, nofollow','cross-origin-resource-policy':'same-origin','accept-ranges':'bytes','content-disposition':'inline'};
      if(requested===false)return new Response(null,{status:416,headers:{...headers,'content-range':`bytes */${media.byte_size}`}});
      const object=await env.BUCKET.get(media.object_key,requested?{range:requested}:undefined);if(!object)fail(404,'Media not found.');
      headers['content-length']=String(requested?requested.length:media.byte_size);if(requested)headers['content-range']=`bytes ${requested.offset}-${requested.offset+requested.length-1}/${media.byte_size}`;
      if(request.method==='HEAD')return new Response(null,{status:requested?206:200,headers});
      let body=object.body;
      if(requested){let bytes=new Uint8Array(object.arrayBuffer?await object.arrayBuffer():await new Response(body).arrayBuffer());if(bytes.length===media.byte_size)bytes=bytes.slice(requested.offset,requested.offset+requested.length);body=bytes;}else if(!body&&object.arrayBuffer)body=await object.arrayBuffer();
      return new Response(body,{status:requested?206:200,headers});
    }
    const result={schemaVersion:1,mode:'preview',shop:{slug:row.slug,name:clean(row.name,100),instagramHandle:row.profile_handle,description:info(row),whatsappNumber:''},products:content.products.map(item=>product(item,token,content.assets)),capabilities:{tryOn:{available:false,reason:'Image generation is not enabled on an outreach sample.',requiresSignIn:true,maxPhotoBytes:8*1024*1024}}};
    if(new TextEncoder().encode(JSON.stringify(result)).length>8*1024*1024)fail(503,'This sample is too large to display.');
    return response(result,200,request.method);
  }catch(error){return response({error:error.status?error.message:'The sample is temporarily unavailable.'},error.status||503,request.method);}
}
