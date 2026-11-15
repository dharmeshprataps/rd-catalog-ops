/** Shared catalogue commands are the only product validation/write path. */
const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const PRODUCT_KEYS = ['title','description','price','sizes','fabric','work','availability','colour','category','reelUrl','photoMediaId','videoMediaId','status','factsConfirmed'];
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
  if (Object.hasOwn(data,'status')) {
    if (!['draft','published','archived'].includes(data.status)) fail(400,'Invalid product status.');
    result.status = data.status;
  }
  // Changing facts or their source needs a fresh explicit seller confirmation.
  const changedFacts = ['title','description','price','sizes','fabric','work','availability','colour','category','reelUrl','photoMediaId','videoMediaId'].some((key) => Object.hasOwn(data,key));
  if (changedFacts) result.facts_confirmed = 0;
  if (Object.hasOwn(data,'factsConfirmed')) {
    if (typeof data.factsConfirmed !== 'boolean') fail(400,'factsConfirmed must be true or false.');
    result.facts_confirmed = data.factsConfirmed ? 1 : 0;
  }
  return result;
}
function storedSizes(product) { try { const value = JSON.parse(product.sizes_json); return Array.isArray(value) ? value.join(', ') : String(value ?? ''); } catch { return ''; } }
async function validateMediaBindings(product,repository) {
  for (const [column,kind] of [['photo_media_id','photo'],['video_media_id','video']]) {
    if (!product[column]) continue;
    const media = await repository.getMedia(product[column]);
    if (!media || media.shop_id !== product.shop_id || media.kind !== kind) fail(400,`Choose a ${kind} uploaded to your shop.`);
  }
}
function validatePublish(product,shop) {
  if (product.status !== 'published') return;
  if (!shop.whatsapp_number) fail(400,'Add your WhatsApp number before publishing.');
  if (!product.title || !(product.reel_url || product.photo_media_id || product.video_media_id) || !product.price || !storedSizes(product) || !product.fabric || !product.work || !product.availability || !product.facts_confirmed) fail(400,'Confirm title, source, price, sizes, fabric, work and availability before publishing.');
}
export async function productView(product,repository) {
  const [photo,video] = await Promise.all([product.photo_media_id ? repository.getMedia(product.photo_media_id) : null,product.video_media_id ? repository.getMedia(product.video_media_id) : null]);
  return {id:product.id,title:product.title,description:product.description,price:product.price,sizes:storedSizes(product),fabric:product.fabric,work:product.work,availability:product.availability,colour:product.colour,category:product.category,reelUrl:product.reel_url,photoMediaId:product.photo_media_id,videoMediaId:product.video_media_id,photoMedia:mediaView(photo),videoMedia:mediaView(video),status:product.status,factsConfirmed:Boolean(product.facts_confirmed),version:product.version};
}
export function publicProduct(product) {
  const reels = [];
  if (product.reel_url || product.video_media_id) reels.push({...product.reel_url ? {url:product.reel_url} : {},...product.video_media_id ? {mediaUrl:`/api/platform/media/${product.video_media_id}`} : {}});
  return {id:product.id,title:product.title,description:product.description,price:product.price,sizes:storedSizes(product),fabric:product.fabric,work:product.work,availability:product.availability,colour:product.colour,category:product.category,reelUrl:product.reel_url,photos:product.photo_media_id ? [{url:`/api/platform/media/${product.photo_media_id}`}] : [],reels,design:{colour:product.colour,category:product.category,silhouette:product.description,embroidery:product.work,uncertainties:[]}};
}

/** Intake may supply an atomic commit, while retaining the same canonical product command. */
export async function createCatalogProduct({repository,shop,data,now,commit}) {
  const date=stamp(now);
  const product=productInput(data,{id:crypto.randomUUID(),shop_id:shop.id,title:'',description:'',price:'',sizes_json:'""',fabric:'',work:'',availability:'',colour:'',category:'',reel_url:'',photo_media_id:null,video_media_id:null,status:'draft',facts_confirmed:0,version:1,created_at:date,updated_at:date},false);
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
