/** Read-only, versioned data projection. No templates, components or layout instructions. */
import { createD1Repository } from './repository.mjs';
import { getTryonCapability } from './tryon-queue.mjs';
import { storedProductGallery, coverFirstPhotoIds } from './product-gallery.mjs';

export const STOREFRONT_SCHEMA_VERSION=1;
const MAX_PRODUCTS=500;
const MAX_MEDIA_REFERENCES=18000; // 500 products × (24 photos + 12 videos/source Reels).
const MAX_RESPONSE_BYTES=8*1024*1024;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DESIGN_KEYS=['category','colour','silhouette','neckline','sleeves','embroidery','motifPlacement','hem','dupattas'];
const error=(status,message)=>Object.assign(new Error(message),{status});
function text(value,max=2000){
  if(value==null)return'';
  if(Array.isArray(value))return value.slice(0,30).map(v=>text(v,max)).filter(Boolean).join('; ').slice(0,max);
  if(typeof value==='object')return Object.entries(value).slice(0,30).map(([k,v])=>`${text(k,80)}: ${text(v,max)}`).join('; ').slice(0,max);
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,' ').trim().slice(0,max);
}
function reelUrl(value){
  try{const u=new URL(value);return u.protocol==='https:'&&['instagram.com','www.instagram.com'].includes(u.hostname)&&!u.username&&!u.password&&!u.port&&/^\/(reel|p|tv)\/[A-Za-z0-9_-]{1,64}\/?$/.test(u.pathname)?`https://www.instagram.com${u.pathname.replace(/\/$/,'')}/`:'';}catch{return'';}
}
const fileName=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,220}$/.test(value)?value:'';
function designView(source={}){
  const result=Object.fromEntries(DESIGN_KEYS.map(key=>[key,text(source[key])]));
  result.uncertainties=Array.isArray(source.uncertainties)?source.uncertainties.slice(0,30).map(v=>text(v,1000)).filter(Boolean):[];
  return result;
}
function productBase(source){
  return{
    id:text(source.id,160),title:text(source.title,160),description:text(source.description),price:text(source.price,64),sizes:text(source.sizes,240),
    fabric:text(source.fabric,160),work:text(source.work,300),availability:text(source.availability,160),design:designView(source.design),photos:[],reels:[],
  };
}
function publishedProduct(row){
  let sizes='';try{sizes=JSON.parse(row.sizes_json);}catch{/* Unknown facts stay unknown. */}
  const p=productBase({...row,sizes,design:{category:row.category,colour:row.colour,silhouette:row.description,embroidery:row.work}});
  p.listingType=row.listing_type || 'sale';
  p.securityDeposit=row.security_deposit || '';
  p.photos=coverFirstPhotoIds(row).filter(id=>UUID.test(id)).map(id=>({url:`/api/platform/media/${id}`}));
  p.reels=storedProductGallery(row).reels.map(entry=>({url:reelUrl(entry.url),...(UUID.test(entry.mediaId||'')?{mediaUrl:`/api/platform/media/${entry.mediaId}`} : {}),mixedProducts:false})).filter(entry=>entry.url||entry.mediaUrl);
  return p;
}
/** Legacy sample is an explicit backend demo fixture, never a live tenant database. */
const DEMO_FIT_EXAMPLES = [
  {bust:34, waist:28, hips:38, blouseLength:15, skirtLength:42, dupattaLength:90},
  {bust:36, waist:30, hips:40, blouseLength:15.5, skirtLength:43, dupattaLength:94},
  {bust:38, waist:32, hips:42, blouseLength:16, skirtLength:44, dupattaLength:96}
];

export function demoReadModel(catalogue, {includeExampleMeasurements = false} = {}) {
  if(!catalogue||!Array.isArray(catalogue.products)||catalogue.products.length>MAX_PRODUCTS)throw error(404,'The demonstration is unavailable.');
  const products=catalogue.products.map((source,index)=>{
    const p=productBase(source);
    if (includeExampleMeasurements) p.exampleMeasurementsInches = DEMO_FIT_EXAMPLES[index % DEMO_FIT_EXAMPLES.length];
    p.photos=(Array.isArray(source.photos)?source.photos:[]).slice(0,24).map(photo=>({filename:fileName(photo.filename)})).filter(photo=>photo.filename);
    p.reels=(Array.isArray(source.reels)?source.reels:[]).slice(0,12).map(reel=>({url:reelUrl(reel.url),...(fileName(reel.filename)?{filename:reel.filename}:{}),mixedProducts:reel.mixedProducts===true})).filter(reel=>reel.url||reel.filename);
    return p;
  });
  const whatsappNumber=text(catalogue.seller?.whatsappNumber,16);
  return{schemaVersion:STOREFRONT_SCHEMA_VERSION,mode:'demo',shop:{slug:'demo',name:text(catalogue.seller?.name,100)||'The collection',instagramHandle:text(catalogue.seller?.handle,30).replace(/^@/,''),description:'Explore the collection through original photographs and films.',whatsappNumber:/^[1-9]\d{7,14}$/.test(whatsappNumber)?whatsappNumber:''},products,capabilities:{tryOn:{available:false,reason:'Try-on is not connected to this read-only demonstration.',requiresSignIn:true,maxPhotoBytes:8*1024*1024}}};
}
export async function shopReadModel(slug,env,{repository=createD1Repository(env.DB),now=Date.now,tryonCapability=getTryonCapability}={}){
  const shop=await repository.getShopBySlug(slug);
  if(!shop)throw error(404,'Shop not found.');
  const rows=await repository.listProducts(shop.id,true);
  if(rows.length>MAX_PRODUCTS)throw error(503,'This catalogue exceeds the supported product limit.');
  const products=rows.filter(row=>row.shop_id===shop.id&&row.status==='published').map(publishedProduct);
  let tryOn={available:false,reason:'Try-on is unavailable. You can still enquire with the store.',requiresSignIn:true,maxPhotoBytes:8*1024*1024};
  try{
    const result=await tryonCapability(env,shop.slug,now());
    tryOn={available:result.available===true,reason:text(result.reason,1000),requiresSignIn:result.requiresSignIn===true,maxPhotoBytes:8*1024*1024};
  }catch{/* Catalogue browsing never depends on Mac availability. */}
  return{schemaVersion:STOREFRONT_SCHEMA_VERSION,mode:'shop',shop:{slug:shop.slug,name:text(shop.name,100),instagramHandle:text(shop.instagram_handle,30),description:text(shop.description),whatsappNumber:/^[1-9]\d{7,14}$/.test(shop.whatsapp_number||'')?shop.whatsapp_number:''},products,capabilities:{tryOn}};
}
export async function handleStorefrontRequest(request,env={},options={}){
  const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'same-origin'};
  const respond=(data,status=200)=>new Response(request.method==='HEAD'?null:JSON.stringify(data),{status,headers});
  try{
    if(!['GET','HEAD'].includes(request.method))return new Response(JSON.stringify({error:'This storefront API is read-only.'}),{status:405,headers:{...headers,allow:'GET, HEAD'}});
    const url=new URL(request.url);let result;
    if(url.pathname==='/api/storefront/v1/demo')result=demoReadModel(options.demoCatalogue, {includeExampleMeasurements:url.searchParams.get('measurements')==='example'});
    else{
      const match=/^\/api\/storefront\/v1\/shops\/([a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9]))\/?$/.exec(url.pathname);
      if(!match)throw error(404,'Storefront API route not found.');
      result=await shopReadModel(match[1],env,options);
    }
    if(result.products.reduce((total,product)=>total+product.photos.length+product.reels.length,0)>MAX_MEDIA_REFERENCES||new TextEncoder().encode(JSON.stringify(result)).length>MAX_RESPONSE_BYTES)throw error(503,'This catalogue is too large to load safely.');
    return respond(result);
  }catch(err){return respond({error:err.status?err.message:'The catalogue is temporarily unavailable.'},err.status||503);}
}
