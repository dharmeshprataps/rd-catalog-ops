/** Instagram is an intake writer. It never fetches media or decides storefront layout. */
import { canonicalReelUrl, createCatalogProduct, fail, plain, productView, strictObject } from './catalog-commands.mjs';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const UNIT_KEY=/^[A-Za-z0-9:_-]{1,160}$/;
const DRAFT_LIMITS={title:160,description:2000,colour:100,category:100,work:300};
const digest=async(value)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');
const stamp=(now)=>new Date(now?.()??new Date()).toISOString();
export function intakeView(source){
  return {id:source.id,sourceKind:source.source_kind,sourceUrl:source.source_url,unitKey:source.source_key.slice(source.source_key.indexOf(':')+1)||'post',status:'needs-review',productId:source.product_id};
}
export function validateIntakeInput(data){
  strictObject(data,['source','draft','requestId']);
  strictObject(data.source,['kind','url','unitKey']);
  strictObject(data.draft===undefined?{}:data.draft,Object.keys(DRAFT_LIMITS));
  if(data.source.kind!=='instagram-reel')fail(400,'Use an Instagram Reel or post source.');
  if(!UUID.test(data.requestId||''))fail(400,'A valid intake request ID is required.');
  const sourceUrl=canonicalReelUrl(data.source.url);
  if(!sourceUrl)fail(400,'An Instagram Reel or post link is required.');
  const unitKey=data.source.unitKey===undefined?'post':plain(data.source.unitKey,'unitKey',160,{empty:false});
  if(!UNIT_KEY.test(unitKey))fail(400,'Use a safe source unit identifier.');
  const draft={};for(const [key,max]of Object.entries(DRAFT_LIMITS))draft[key]=data.draft?.[key]===undefined?'':plain(data.draft[key],key,max);
  const shortcode=new URL(sourceUrl).pathname.split('/')[2];
  return {requestId:data.requestId.toLowerCase(),sourceKind:'instagram-reel',sourceKey:`${shortcode}:${unitKey}`,sourceUrl,unitKey,draft};
}
export async function submitCatalogIntake({repository,shop,data,now,gallery}){
  const input=validateIntakeInput(data);
  const payloadHash=await digest(JSON.stringify({source:{kind:input.sourceKind,url:input.sourceUrl,unitKey:input.unitKey},draft:Object.fromEntries(Object.entries(input.draft).filter(([key,value])=>key!=='work'||value))}));
  const date=stamp(now);let committed;
  const product=await createCatalogProduct({repository,shop,now,data:{...input.draft,...(gallery ?? {reelUrl:input.sourceUrl}),status:'draft',factsConfirmed:false},commit:async(candidate)=>{
    const source={id:crypto.randomUUID(),shop_id:shop.id,source_kind:input.sourceKind,source_key:input.sourceKey,source_url:input.sourceUrl,product_id:candidate.id,request_id:input.requestId,payload_hash:payloadHash,created_at:date};
    const request={shop_id:shop.id,request_id:input.requestId,payload_hash:payloadHash,source_id:source.id,created_at:date};
    committed=await repository.commitDraftIntake({source,product:candidate,request});
    if(committed.kind==='request-conflict')fail(409,'This intake request ID already has different inputs.');
    if(committed.kind==='receipt-limit')fail(429,'Your shop has reached its intake request limit.');
    if(committed.kind==='product-limit')fail(409,'Your shop has reached its product limit.');
    return committed.product;
  }});
  return {intake:intakeView(committed.source),product:await productView(product,repository),created:committed.kind==='created'};
}
export async function listCatalogIntakes({repository,shop}){return (await repository.listIntakes(shop.id)).map(intakeView);}
