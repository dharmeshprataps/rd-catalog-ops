/** Small first-party aggregates. No customer identity, raw session IDs or URLs are retained. */
import { CatalogError, fail, strictObject } from './catalog-commands.mjs';
import { createD1Repository } from './repository.mjs';
import { resolveSellerIdentity } from './seller-auth.mjs';
import { resolveAccessibleShop, canAccessShop } from './shop-access.mjs';
import { storedProductGallery } from './product-gallery.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const KINDS=new Set(['visit','impression','product-open','whatsapp-tap','reel-play']);
const SOURCES=new Set(['instagram','whatsapp','direct','other']);
const DAY=86400000;
const json=(data,status=200)=>Response.json(data,{status,headers:{'cache-control':'private, no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
const first=(db,sql,...values)=>db.prepare(sql).bind(...values).first();
const all=async(db,sql,...values)=>(await db.prepare(sql).bind(...values).all()).results||[];
const count=value=>Number(value||0);
const rate=(part,total)=>total?Math.round(part/total*1000)/10:null;
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),v=>v.toString(16).padStart(2,'0')).join('');

async function body(request){
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))fail(415,'Send JSON metric events.');
  const declared=request.headers.get('content-length');if(declared&&(!/^\d+$/.test(declared)||Number(declared)>16384))fail(413,'Metric payload is too large.');
  const reader=request.body?.getReader();if(!reader)fail(400,'Metric events are required.');const chunks=[];let size=0;
  try{while(true){const{done,value}=await reader.read();if(done)break;size+=value.length;if(size>16384){await reader.cancel();fail(413,'Metric payload is too large.');}chunks.push(value);}}finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{fail(400,'Invalid metric events.');}
}
function validateEvents(data){
  strictObject(data,['shopSlug','sessionId','events']);
  if(typeof data.shopSlug!=='string'||!/^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/.test(data.shopSlug)||!UUID.test(data.sessionId||'')||!Array.isArray(data.events)||data.events.length<1||data.events.length>20)fail(400,'Send a shop, anonymous session and 1–20 events.');
  const ids=new Set();for(const event of data.events){
    strictObject(event,['id','kind','productId','mediaIndex','source']);
    if(!UUID.test(event.id||'')||ids.has(event.id)||!KINDS.has(event.kind))fail(400,'Invalid metric event.');ids.add(event.id);
    if(event.productId!==undefined&&!UUID.test(event.productId||''))fail(400,'Invalid metric product.');
    if(['impression','product-open','reel-play'].includes(event.kind)&&!event.productId)fail(400,'This event needs a published product.');
    if(event.kind==='visit'&&(event.productId!==undefined||event.mediaIndex!==undefined))fail(400,'A visit cannot identify product media.');
    if(event.kind==='reel-play'){if(!Number.isInteger(event.mediaIndex)||event.mediaIndex<0||event.mediaIndex>11)fail(400,'Invalid video index.');}
    else if(event.mediaIndex!==undefined)fail(400,'Only video plays include a media index.');
    if(event.source!==undefined&&(event.kind!=='visit'||!SOURCES.has(event.source)))fail(400,'Use an allowed visit source.');
  }
  return data;
}
async function cleanup(db,shopId,now){
  // Idle shops are physically cleaned on their next metric/insights request.
  // Queries always exclude older data, even while bounded cleanup catches up.
  await db.prepare('DELETE FROM metric_sessions WHERE session_hash IN (SELECT session_hash FROM metric_sessions WHERE shop_id=? AND created_at<? ORDER BY created_at LIMIT 200)').bind(shopId,now-30*DAY).run();
}
async function ingest(request,env,now){
  if(request.method!=='POST')fail(405,'Use POST for metric events.');
  if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site')fail(403,'Metrics must come from this shop website.');
  const data=validateEvents(await body(request)),repository=createD1Repository(env.DB),shop=await repository.getShopBySlug(data.shopSlug);
  if(!shop)fail(404,'Shop not found.');
  if(/bot|crawler|spider|headlesschrome|lighthouse/i.test(request.headers.get('user-agent')||'')||await canAccessShop(request,env,repository,shop.id,{now:()=>now}))return json({accepted:0,ignored:data.events.length},202);
  const products=new Map((await repository.listProducts(shop.id,true)).map(p=>[p.id,p]));
  for(const event of data.events)if(event.productId){const product=products.get(event.productId);if(!product||product.shop_id!==shop.id||product.status!=='published')fail(400,'Use a published product from this shop.');if(event.kind==='reel-play'&&event.mediaIndex>=storedProductGallery(product).reels.length)fail(400,'Video is not part of this product.');}
  const db=env.DB,day=new Date(now).toISOString().slice(0,10),sessionHash=await digest(`${shop.id}:${day}:${data.sessionId.toLowerCase()}`);
  const source=data.events.find(event=>event.kind==='visit')?.source||'direct';
  await cleanup(db,shop.id,now);
  const statements=[db.prepare('INSERT INTO metric_sessions(session_hash,shop_id,day,source,created_at) SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM metric_sessions WHERE shop_id=? AND day=?)<1000 ON CONFLICT(session_hash) DO NOTHING').bind(sessionHash,shop.id,day,source,now,shop.id,day)];
  for(const event of data.events){const eventKey=`${event.kind}:${event.productId||''}:${event.mediaIndex??''}`;statements.push(db.prepare('INSERT INTO metric_events(session_hash,event_key,shop_id,day,kind,product_id,media_index,created_at) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM metric_sessions WHERE session_hash=? AND shop_id=?) AND (SELECT COUNT(*) FROM metric_events WHERE session_hash=?)<100 ON CONFLICT(session_hash,event_key) DO NOTHING').bind(sessionHash,eventKey,shop.id,day,event.kind,event.productId||null,event.mediaIndex??null,now,sessionHash,shop.id,sessionHash));}
  const results=await db.batch(statements),accepted=results.slice(1).reduce((total,result)=>total+count(result.meta?.changes),0);
  return json({accepted,ignored:data.events.length-accepted},202);
}
async function report(request,env,now){
  if(request.method!=='GET')fail(405,'Use GET for seller insights.');
  const user=await resolveSellerIdentity(request,env,{now:()=>now});if(!user)fail(401,'Sign in to view your shop insights.');
  const url=new URL(request.url);if([...url.searchParams.keys()].some(key=>key!=='days')||url.searchParams.getAll('days').length>1)fail(400,'Choose a 7 or 30 day report.');
  const days=Number(url.searchParams.get('days')??7);if(![7,30].includes(days))fail(400,'Choose a 7 or 30 day report.');
  const repository=createD1Repository(env.DB),shop=await resolveAccessibleShop(request,env,repository,{user,now:()=>now});if(!shop)fail(404,'Create your shop first.');
  const db=env.DB,start=Date.UTC(new Date(now).getUTCFullYear(),new Date(now).getUTCMonth(),new Date(now).getUTCDate())-(days-1)*DAY,day=new Date(start).toISOString().slice(0,10);
  await cleanup(db,shop.id,now);
  const summary=await first(db,"SELECT COUNT(DISTINCT s.session_hash) AS visits,COUNT(DISTINCT CASE WHEN e.kind='product-open' THEN s.session_hash END) AS productViewSessions,COUNT(DISTINCT CASE WHEN e.kind='whatsapp-tap' THEN s.session_hash END) AS whatsappSessions,SUM(CASE WHEN e.kind='product-open' THEN 1 ELSE 0 END) AS productOpens,SUM(CASE WHEN e.kind='whatsapp-tap' THEN 1 ELSE 0 END) AS whatsappTaps FROM metric_sessions s LEFT JOIN metric_events e ON e.session_hash=s.session_hash WHERE s.shop_id=? AND s.day>=?",shop.id,day);
  for(const key of ['visits','productViewSessions','whatsappSessions','productOpens','whatsappTaps'])summary[key]=count(summary[key]);summary.enquiryIntentRate=rate(summary.whatsappSessions,summary.visits);
  const dailyRows=new Map((await all(db,"SELECT s.day,COUNT(DISTINCT s.session_hash) AS visits,COUNT(DISTINCT CASE WHEN e.kind='product-open' THEN s.session_hash END) AS productViewSessions,COUNT(DISTINCT CASE WHEN e.kind='whatsapp-tap' THEN s.session_hash END) AS whatsappSessions FROM metric_sessions s LEFT JOIN metric_events e ON e.session_hash=s.session_hash WHERE s.shop_id=? AND s.day>=? GROUP BY s.day",shop.id,day)).map(row=>[row.day,row]));
  const daily=Array.from({length:days},(_,index)=>{const key=new Date(start+index*DAY).toISOString().slice(0,10),row=dailyRows.get(key);return {day:key,visits:count(row?.visits),productViewSessions:count(row?.productViewSessions),whatsappSessions:count(row?.whatsappSessions)};});
  const products=(await all(db,"SELECT e.product_id AS id,p.title,COUNT(DISTINCT CASE WHEN e.kind='impression' THEN e.session_hash END) AS impressions,COUNT(DISTINCT CASE WHEN e.kind='product-open' THEN e.session_hash END) AS opens,COUNT(DISTINCT CASE WHEN e.kind='whatsapp-tap' THEN e.session_hash END) AS whatsappTaps,SUM(CASE WHEN e.kind='reel-play' THEN 1 ELSE 0 END) AS reelPlays,COUNT(DISTINCT CASE WHEN e.kind='product-open' AND EXISTS(SELECT 1 FROM metric_events i WHERE i.session_hash=e.session_hash AND i.product_id=e.product_id AND i.kind='impression') THEN e.session_hash END) AS impressionOpens,COUNT(DISTINCT CASE WHEN e.kind='whatsapp-tap' AND EXISTS(SELECT 1 FROM metric_events o WHERE o.session_hash=e.session_hash AND o.product_id=e.product_id AND o.kind='product-open') THEN e.session_hash END) AS viewedTaps FROM metric_events e LEFT JOIN products p ON p.id=e.product_id AND p.shop_id=e.shop_id WHERE e.shop_id=? AND e.day>=? AND e.product_id IS NOT NULL GROUP BY e.product_id,p.title ORDER BY whatsappTaps DESC,opens DESC,e.product_id LIMIT 500",shop.id,day)).map(row=>({id:row.id,title:row.title||'Removed product',impressions:count(row.impressions),opens:count(row.opens),whatsappTaps:count(row.whatsappTaps),reelPlays:count(row.reelPlays),openRate:rate(count(row.impressionOpens),count(row.impressions)),enquiryIntentRate:rate(count(row.viewedTaps),count(row.opens))}));
  const sources=(await all(db,"SELECT s.source,COUNT(DISTINCT s.session_hash) AS visits,COUNT(DISTINCT CASE WHEN e.kind='whatsapp-tap' THEN s.session_hash END) AS whatsappSessions FROM metric_sessions s LEFT JOIN metric_events e ON e.session_hash=s.session_hash WHERE s.shop_id=? AND s.day>=? GROUP BY s.source ORDER BY visits DESC,s.source",shop.id,day)).map(row=>({source:row.source,visits:count(row.visits),whatsappSessions:count(row.whatsappSessions)}));
  const healthRow=await first(db,"SELECT SUM(CASE WHEN status='draft' THEN 1 ELSE 0 END) AS drafts,SUM(CASE WHEN status='published' THEN 1 ELSE 0 END) AS published,SUM(CASE WHEN status!='archived' AND photo_media_id IS NULL THEN 1 ELSE 0 END) AS missingCover,SUM(CASE WHEN status!='archived' AND (facts_confirmed=0 OR title='' OR price='' OR sizes_json IN ('[]','\"\"') OR fabric='' OR work='' OR availability='') THEN 1 ELSE 0 END) AS missingDetails FROM products WHERE shop_id=?",shop.id);
  const importRow=await first(db,"SELECT COUNT(*) AS total,SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS completed,SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,SUM(CASE WHEN status IN ('queued','collecting','analyzing','applying') THEN 1 ELSE 0 END) AS active,SUM(created_count) AS created,SUM(reused_count) AS reused,SUM(CASE WHEN status='completed' AND error IS NOT NULL THEN 1 ELSE 0 END) AS mediaWarnings FROM instagram_import_jobs WHERE shop_id=? AND created_at>=?",shop.id,start);
  const health={...Object.fromEntries(['drafts','published','missingCover','missingDetails'].map(key=>[key,count(healthRow[key])])),missingWhatsapp:!shop.whatsapp_number,import:Object.fromEntries(['total','completed','failed','active','created','reused','mediaWarnings'].map(key=>[key,count(importRow[key])]))};
  return json({window:{days,from:new Date(start).toISOString(),to:new Date(now).toISOString()},summary,daily,products,sources,health});
}

export async function handleInsightsRequest(request,env={},options={}){
  try{
    const path=new URL(request.url).pathname,now=Number(new Date(options.now?.()??Date.now()));
    if(!env.DB?.prepare||!env.DB?.batch)fail(503,'Insights storage is unavailable.');
    if(path==='/api/platform/metrics/events')return await ingest(request,env,now);
    if(path==='/api/platform/insights')return await report(request,env,now);
    fail(404,'Insights route not found.');
  }catch(error){return json({error:error instanceof CatalogError?error.message:'Insights are temporarily unavailable. Please try again.'},error instanceof CatalogError?error.status:503);}
}
