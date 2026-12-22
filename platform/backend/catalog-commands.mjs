/** Shared catalogue commands are the only product validation/write path. */
import { storedProductGallery, coverFirstPhotoIds } from './product-gallery.mjs';
const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const PRODUCT_KEYS = ['listingType','securityDeposit','title','description','price','sizes','fabric','work','availability','colour','category','reelUrl','photoMediaId','videoMediaId','photoMediaIds','reels','coverMediaId','status','factsConfirmed'];
const LIMITS = { title:160,description:2000,price:64,sizes:240,fabric:160,work:300,availability:160,colour:100,category:100 };
export class CatalogError extends Error { constructor(status,message) { super(message); this.status = status; } }
export const fail = (status,message) => { throw new CatalogError(status,message); };
export function plain(value,key,max,{empty = true} = {}) {
  if (typeof value !== 'string') fail(400,`${key} must be text.`);
  const result = value.trim();
  if (result.length > max || (!empty && !result) || /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(result)) fail(400,`${key} is invalid or too long.`);
  return result;
}
export function strictObject(data,keys) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400,'Expected a JSON object.');
  for (const key of Object.keys(data)) if (!keys.includes(key)) fail(400,`Unknown field: ${key.slice(0,80)}.`);
}
const stamp = (now) => { const value=now?.()??new Date();return new Date(value).toISOString(); };
const mediaView = (media) => media ? {id:media.id,url:`/api/platform/media/${media.id}`,mimeType:media.mime_type,size:media.byte_size,kind:media.kind} : null;
export function canonicalReelUrl(value) {
  if (value === '') return '';
  const input = plain(value,'reelUrl',500);
  let url; try { url = new URL(input); } catch { fail(400,'Use an Instagram Reel or post link.'); }
  if (url.protocol !== 'https:' || !['instagram.com','www.instagram.com'].includes(url.hostname.toLowerCase()) || url.port || url.username || url.password || !/^\/(reel|p|tv)\/[A-Za-z0-9_-]{5,64}\/?$/.test(url.pathname)) fail(400,'Use an Instagram Reel or post link.');
  return `https://www.instagram.com${url.pathname.replace(/\/$/,'')}/`;
}
function sizesString(value) {
  if (Array.isArray(value)) {
    if (value.length > 30) fail(400,'Too many sizes.');
    value = value.map((entry) => plain(entry,'sizes',32,{empty:false})).join(', ');
  }
  return plain(value,'sizes',LIMITS.sizes);
}
function mediaId(value,label) { if(typeof value!=='string'||!UUID.test(value))fail(400,`${label} must identify an uploaded media file.`);return value.toLowerCase(); }
function galleryInput(data,existing,result) {
  if(Object.hasOwn(data,'photoMediaIds')&&Object.hasOwn(data,'photoMediaId'))fail(400,'Use the photo gallery or the legacy cover field, rather than both.');
  if(Object.hasOwn(data,'reels')&&(Object.hasOwn(data,'videoMediaId')||Object.hasOwn(data,'reelUrl')))fail(400,'Use the Reel gallery or the legacy source fields, rather than both.');
  const old=storedProductGallery(existing);
  const oldPrimaryReel=old.reels[0]??{};
  let photos=[...old.photoMediaIds],reels=old.reels.map(entry=>({...entry})),cover=old.coverMediaId;
  if(Object.hasOwn(data,'photoMediaIds')) {
    if(!Array.isArray(data.photoMediaIds)||data.photoMediaIds.length>24)fail(400,'Choose up to 24 product photos.');
    photos=data.photoMediaIds.map(value=>mediaId(value,'photoMediaIds'));
    if(new Set(photos).size!==photos.length)fail(400,'Each gallery photo must appear only once.');
  } else if(Object.hasOwn(data,'photoMediaId')) {
    const id=result.photo_media_id,index=photos.indexOf(old.coverMediaId);
    if(id===null)photos=photos.filter(value=>value!==old.coverMediaId);
    else if(!photos.includes(id)) { if(index>=0)photos.splice(index,1,id);else photos.unshift(id); }
    cover=id;
  }
  if(Object.hasOwn(data,'reels')) {
    if(!Array.isArray(data.reels)||data.reels.length>12)fail(400,'Choose up to 12 videos or Reel links.');
    const ids=new Set(),urls=new Set();
    reels=data.reels.map(entry=>{
      strictObject(entry,['mediaId','url']);const result={};
      if(Object.hasOwn(entry,'mediaId')) { result.mediaId=mediaId(entry.mediaId,'reel mediaId');if(ids.has(result.mediaId))fail(400,'Each gallery video must appear only once.');ids.add(result.mediaId); }
      if(Object.hasOwn(entry,'url')) { result.url=canonicalReelUrl(entry.url);if(!result.url)fail(400,'Use a valid Instagram source link.');const shortcode=new URL(result.url).pathname.split('/')[2];if(urls.has(shortcode))fail(400,'Each Instagram source must appear only once.');urls.add(shortcode); }
      if(!result.mediaId&&!result.url)fail(400,'Choose a video or Instagram source for each gallery entry.');return result;
    });
  } else {
    if(Object.hasOwn(data,'videoMediaId')) {
      const id=result.video_media_id;let index=reels.findIndex(entry=>entry.mediaId===oldPrimaryReel.mediaId&&oldPrimaryReel.mediaId);
      if(index<0&&id)index=reels.findIndex(entry=>!entry.mediaId&&entry.url===oldPrimaryReel.url);
      if(index>=0) { if(id)reels[index].mediaId=id;else delete reels[index].mediaId; }
      else if(id&&!reels.some(entry=>entry.mediaId===id))reels.unshift({mediaId:id});
    }
    if(Object.hasOwn(data,'reelUrl')) {
      const url=result.reel_url;let index=reels.findIndex(entry=>entry.url===oldPrimaryReel.url&&oldPrimaryReel.url);
      if(index<0&&url)index=reels.findIndex(entry=>!entry.url);
      if(index>=0) { if(url)reels[index].url=url;else delete reels[index].url; }
      else if(url&&!reels.some(entry=>entry.url===url))reels.unshift({url});
    }
    reels=reels.filter(entry=>entry.mediaId||entry.url);
  }
  if(photos.length>24||reels.length>12)fail(400,'The product gallery has reached its media limit.');
  const videoIds=reels.map(entry=>entry.mediaId).filter(Boolean),sourceIds=reels.map(entry=>entry.url&&new URL(entry.url).pathname.split('/')[2]).filter(Boolean);
  if(new Set(videoIds).size!==videoIds.length||new Set(sourceIds).size!==sourceIds.length)fail(400,'Each gallery video and Instagram source must appear only once.');
  if(Object.hasOwn(data,'coverMediaId'))cover=data.coverMediaId===null?null:mediaId(data.coverMediaId,'coverMediaId');
  if(cover!==null&&!photos.includes(cover)) {
    if(Object.hasOwn(data,'coverMediaId'))fail(400,'Choose a cover from this product’s photos.');
    cover=null;
  }
  cover??=photos[0]??null;
  result.photo_media_ids_json=JSON.stringify(photos);result.reels_json=JSON.stringify(reels);
  // Legacy clients see one primary Reel, so both mirrors must describe that
  // same entry rather than pairing a link from one clip with another video.
  result.photo_media_id=cover;result.video_media_id=reels[0]?.mediaId??null;result.reel_url=reels[0]?.url??'';
}
function productInput(data,existing,isUpdate) {
  strictObject(data,isUpdate ? [...PRODUCT_KEYS,'version'] : PRODUCT_KEYS);
  const result = {...existing};
  for (const key of Object.keys(LIMITS)) {
    if (!Object.hasOwn(data,key)) continue;
    let value = data[key];
    if (key === 'price' && typeof value === 'number' && Number.isFinite(value)) value = String(value);
    if (key === 'sizes') result.sizes_json = JSON.stringify(sizesString(value));
    else result[key] = plain(value,key,LIMITS[key]);
  }
  if (Object.hasOwn(data,'reelUrl')) result.reel_url = canonicalReelUrl(data.reelUrl);
  for (const [field,column] of [['photoMediaId','photo_media_id'],['videoMediaId','video_media_id']]) {
    if (!Object.hasOwn(data,field)) continue;
    if (data[field] !== null && (typeof data[field] !== 'string' || !ID.test(data[field]))) fail(400,`${field} is invalid.`);
    result[column] = data[field];
  }
  result.listing_type = data.listingType ?? result.listing_type ?? 'sale';
  if (!['sale','rent'].includes(result.listing_type)) fail(400,'Choose sale or rental.');
  result.security_deposit = result.listing_type === 'rent' ? data.securityDeposit ?? result.security_deposit ?? '' : '';
  if (typeof result.security_deposit !== 'string' || !/^(?:\d{1,9}(?:\.\d{1,2})?)?$/.test(result.security_deposit)) fail(400,'Enter a valid security deposit.');
  galleryInput(data,existing,result);
  if (Object.hasOwn(data,'status')) {
    if (!['draft','published','archived'].includes(data.status)) fail(400,'Invalid product status.');
    result.status = data.status;
  }
  // Changing facts or their source needs a fresh explicit seller confirmation.
  const changedFacts = ['title','description','price','sizes','fabric','work','availability','colour','category','reelUrl','photoMediaId','videoMediaId','photoMediaIds','reels','coverMediaId'].some((key) => Object.hasOwn(data,key));
  if (changedFacts) result.facts_confirmed = 0;
  if (Object.hasOwn(data,'factsConfirmed')) {
    if (typeof data.factsConfirmed !== 'boolean') fail(400,'factsConfirmed must be true or false.');
    result.facts_confirmed = data.factsConfirmed ? 1 : 0;
  }
  return result;
}
function storedSizes(product) { try { const value = JSON.parse(product.sizes_json); return Array.isArray(value) ? value.join(', ') : String(value ?? ''); } catch { return ''; } }
async function validateMediaBindings(product,repository) {
  const gallery=storedProductGallery(product),bindings=[...gallery.photoMediaIds.map(id=>[id,'photo']),...gallery.reels.filter(entry=>entry.mediaId).map(entry=>[entry.mediaId,'video'])];
  const available=repository.getMediaMany?new Map((await repository.getMediaMany(bindings.map(([id])=>id))).map(media=>[media.id,media])):null;
  for (const [id,kind] of bindings) {
    const media = available?available.get(id):await repository.getMedia(id);
    if (!media || media.shop_id !== product.shop_id || media.kind !== kind) fail(400,`Choose a ${kind} uploaded to your shop.`);
  }
}
function validatePublish(product,shop) {
  if (product.status !== 'published') return;
  if (!shop.whatsapp_number) fail(400,'Add your WhatsApp number before publishing.');
  // Keep the established confirmed, Reel-only publishing path for older clients.
  const confirmedReel = product.facts_confirmed && (product.reel_url || product.video_media_id) && storedSizes(product) && product.fabric && product.work && product.availability;
  if (!product.title || !product.price || !(product.photo_media_id || confirmedReel)) fail(400,'Add a product name, price and cover photo before publishing.');
}
export async function productView(product,repository) {
  const gallery=storedProductGallery(product),ids=[...gallery.photoMediaIds,...gallery.reels.map(entry=>entry.mediaId).filter(Boolean)];
  const files=repository.getMediaMany?await repository.getMediaMany(ids):await Promise.all(ids.map(id=>repository.getMedia(id)));
  const owned=new Map(files.filter(media=>media&&media.shop_id===product.shop_id).map(media=>[media.id,media]));
  const primaryReel=gallery.reels[0]??{},photo=owned.get(gallery.coverMediaId),video=owned.get(primaryReel.mediaId);
  return {id:product.id,title:product.title,description:product.description,listingType:product.listing_type || 'sale',securityDeposit:product.security_deposit || '',price:product.price,sizes:storedSizes(product),fabric:product.fabric,work:product.work,availability:product.availability,colour:product.colour,category:product.category,reelUrl:primaryReel.url??'',photoMediaId:gallery.coverMediaId,videoMediaId:primaryReel.mediaId??null,photoMedia:mediaView(photo),videoMedia:mediaView(video),photoMediaIds:gallery.photoMediaIds,coverMediaId:gallery.coverMediaId,photos:gallery.photoMediaIds.map(id=>mediaView(owned.get(id))).filter(Boolean),reels:gallery.reels.map(entry=>({...entry,...entry.mediaId?{media:mediaView(owned.get(entry.mediaId))}:{}})),status:product.status,factsConfirmed:Boolean(product.facts_confirmed),version:product.version};
}
export function publicProduct(product) {
  const gallery=storedProductGallery(product),reels=gallery.reels.map(entry=>({...entry.url?{url:entry.url}:{},...entry.mediaId?{mediaUrl:`/api/platform/media/${entry.mediaId}`}:{}}));
  return {id:product.id,title:product.title,description:product.description,listingType:product.listing_type || 'sale',securityDeposit:product.security_deposit || '',price:product.price,sizes:storedSizes(product),fabric:product.fabric,work:product.work,availability:product.availability,colour:product.colour,category:product.category,reelUrl:gallery.reels[0]?.url??'',photos:coverFirstPhotoIds(product).map(id=>({url:`/api/platform/media/${id}`})),reels,design:{colour:product.colour,category:product.category,silhouette:product.description,embroidery:product.work,uncertainties:[]}};
}

/** Intake may supply an atomic commit, while retaining the same canonical product command. */
export async function createCatalogProduct({repository,shop,data,now,commit}) {
  const date=stamp(now);
  const product=productInput(data,{id:crypto.randomUUID(),shop_id:shop.id,title:'',description:'',price:'',sizes_json:'""',fabric:'',work:'',availability:'',colour:'',category:'',reel_url:'',photo_media_id:null,video_media_id:null,photo_media_ids_json:'[]',reels_json:'[]',status:'draft',facts_confirmed:0,version:1,created_at:date,updated_at:date},false);
  await validateMediaBindings(product,repository);validatePublish(product,shop);
  const saved=await (commit?commit(product):repository.createProduct(product));
  if(!saved)fail(409,'Your shop has reached its product limit.');
  return saved;
}
export async function updateCatalogProduct({repository,shop,id,data,now}) {
  const existing=await repository.getProduct(id,shop.id);
  if(!existing)fail(404,'Product not found.');
  if(!Number.isSafeInteger(data?.version)||data.version<1)fail(400,'Include the product version when saving.');
  if(data.version!==existing.version)fail(409,'This product changed. Reload it before saving.');
  const product=productInput(data,existing,true);product.version+=1;product.updated_at=stamp(now);
  await validateMediaBindings(product,repository);validatePublish(product,shop);
  const saved=await repository.updateProduct(product,data.version);
  if(!saved)fail(409,'This product changed. Reload it before saving.');
  return saved;
}
