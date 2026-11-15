import { createD1Repository, RepositoryConflict } from './repository.mjs';
import { Buffer } from 'node:buffer';
import { decodeQueueImage } from './tryon-queue.mjs';

const MAX_JSON = 16 * 1024;
const PHOTO_LIMIT = 8 * 1024 * 1024;
const VIDEO_LIMIT = 25 * 1024 * 1024;
const UPLOAD_BODY_LIMIT = VIDEO_LIMIT + 64 * 1024;
const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const PRODUCT_KEYS = ['title','description','price','sizes','fabric','work','availability','colour','category','reelUrl','photoMediaId','videoMediaId','status','factsConfirmed'];
const SHOP_KEYS = ['name','slug','instagramHandle','whatsappNumber','description'];
const LIMITS = { title:160,description:2000,price:64,sizes:240,fabric:160,work:300,availability:160,colour:100,category:100 };
class HttpError extends Error { constructor(status,message) { super(message); this.status = status; } }
const fail = (status,message) => { throw new HttpError(status,message); };
const json = (data,status = 200,extraHeaders = {}) => new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',...extraHeaders}});
const nowDate = (options) => { const value = options.now?.() ?? new Date(); return value instanceof Date ? value : new Date(value); };
const stamp = (options) => nowDate(options).toISOString();
const newId = () => crypto.randomUUID();
function identity(request) {
  const id = request.headers.get('oai-authenticated-user-id');
  if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id)) return null;
  const email = request.headers.get('oai-authenticated-user-email') ?? '';
  const displayName = email.split('@')[0].replace(/[<>\u0000-\u001f\u007f]/g,'').slice(0,80) || 'Seller';
  return {id,displayName};
}
function requireUser(request) { const user = identity(request); if (!user) fail(401,'Sign in to manage your shop.'); return user; }
function requireOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin || origin !== new URL(request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site') fail(403,'This request must come from this site.');
}
function plain(value,key,max,{empty = true} = {}) {
  if (typeof value !== 'string') fail(400,`${key} must be text.`);
  const result = value.trim();
  if (result.length > max || (!empty && !result) || /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(result)) fail(400,`${key} is invalid or too long.`);
  return result;
}
function strictObject(data,keys) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400,'Expected a JSON object.');
  for (const key of Object.keys(data)) if (!keys.includes(key)) fail(400,`Unknown field: ${key.slice(0,80)}.`);
}
async function boundedBytes(request,max) {
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > max)) fail(413,'Request is too large.');
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks = []; let size = 0;
  try {
    while (true) {
      const {value,done} = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); fail(413,'Request is too large.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { result.set(chunk,offset); offset += chunk.byteLength; }
  return result;
}
async function readJSON(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) fail(415,'Send JSON for this request.');
  const bytes = await boundedBytes(request,MAX_JSON);
  try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); }
  catch { fail(400,'Invalid JSON.'); }
}
export function canonicalReelUrl(value) {
  if (value === '') return '';
  const input = plain(value,'reelUrl',500);
  let url; try { url = new URL(input); } catch { fail(400,'Use an Instagram Reel or post link.'); }
  if (url.protocol !== 'https:' || !['instagram.com','www.instagram.com'].includes(url.hostname.toLowerCase()) || url.port || url.username || url.password || !/^\/(reel|p|tv)\/[A-Za-z0-9_-]{5,64}\/?$/.test(url.pathname)) fail(400,'Use an Instagram Reel or post link.');
  return `https://www.instagram.com${url.pathname.replace(/\/$/,'')}/`;
}
function shopInput(data,existing) {
  strictObject(data,SHOP_KEYS);
  const result = {...existing};
  const fields = {name:['name',100],slug:['slug',64],instagramHandle:['instagram_handle',30],whatsappNumber:['whatsapp_number',16],description:['description',2000]};
  for (const [field,[column,max]] of Object.entries(fields)) if (Object.hasOwn(data,field)) result[column] = plain(data[field],field,max);
  if (!result.name) fail(400,'Shop name is required.');
  if (!/^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/.test(result.slug)) fail(400,'Use a 3–64 character shop address with lowercase letters, numbers or hyphens.');
  if (result.instagram_handle && !/^[a-zA-Z0-9._]{1,30}$/.test(result.instagram_handle)) fail(400,'Instagram handle must contain only letters, numbers, dots or underscores.');
  if (result.whatsapp_number && !/^[1-9]\d{7,14}$/.test(result.whatsapp_number)) fail(400,'WhatsApp number must be 8–15 international digits, including country code.');
  return result;
}
const shopView = (shop) => shop ? {id:shop.id,name:shop.name,slug:shop.slug,instagramHandle:shop.instagram_handle,whatsappNumber:shop.whatsapp_number,description:shop.description} : null;
const mediaView = (media) => media ? {id:media.id,url:`/api/platform/media/${media.id}`,mimeType:media.mime_type,size:media.byte_size,kind:media.kind} : null;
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
async function productView(product,repository) {
  const [photo,video] = await Promise.all([product.photo_media_id ? repository.getMedia(product.photo_media_id) : null,product.video_media_id ? repository.getMedia(product.video_media_id) : null]);
  return {id:product.id,title:product.title,description:product.description,price:product.price,sizes:storedSizes(product),fabric:product.fabric,work:product.work,availability:product.availability,colour:product.colour,category:product.category,reelUrl:product.reel_url,photoMediaId:product.photo_media_id,videoMediaId:product.video_media_id,photoMedia:mediaView(photo),videoMedia:mediaView(video),status:product.status,factsConfirmed:Boolean(product.facts_confirmed),version:product.version};
}
function publicProduct(product) {
  const reels = [];
  if (product.reel_url || product.video_media_id) reels.push({...product.reel_url ? {url:product.reel_url} : {},...product.video_media_id ? {mediaUrl:`/api/platform/media/${product.video_media_id}`} : {}});
  return {id:product.id,title:product.title,description:product.description,price:product.price,sizes:storedSizes(product),fabric:product.fabric,work:product.work,availability:product.availability,colour:product.colour,category:product.category,reelUrl:product.reel_url,photos:product.photo_media_id ? [{url:`/api/platform/media/${product.photo_media_id}`}] : [],reels,design:{colour:product.colour,category:product.category,silhouette:product.description,embroidery:product.work,uncertainties:[]}};
}
async function requireShop(request,repository) { const user = requireUser(request); const shop = await repository.getShopByOwner(user.id); if (!shop) fail(404,'Create your shop first.'); return shop; }
export function validateMediaBytes(bytes) {
  const type = sniff(bytes);
  if (bytes.length > type.limit) fail(413,type.kind === 'photo' ? 'Photos must be 8 MiB or smaller.' : 'Videos must be 25 MiB or smaller.');
  if (type.kind === 'photo') {
    try { decodeQueueImage(`data:${type.mime};base64,${Buffer.from(bytes).toString('base64')}`,PHOTO_LIMIT); }
    catch { fail(415,'Use a valid, complete JPEG, PNG or WebP photo with supported dimensions.'); }
  } else validateMp4(bytes);
  return type;
}
function validateMp4(bytes) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const text = (offset,length) => String.fromCharCode(...bytes.subarray(offset,offset + length));
  let count = 0;
  const boxes = (start,end) => {
    const result=[];
    while (start < end) {
      if (++count > 10000 || end-start < 8) fail(415,'Use a complete MP4 video.');
      let size=view.getUint32(start); let header=8;
      if(size===1) { if(end-start<16) fail(415,'Use a complete MP4 video.'); const big=view.getBigUint64(start+8); if(big>BigInt(Number.MAX_SAFE_INTEGER)) fail(415,'Use a complete MP4 video.');size=Number(big);header=16; }
      else if(size===0)size=end-start;
      if(size<header||start+size>end)fail(415,'Use a complete MP4 video.');
      result.push({type:text(start+4,4),start:start+header,end:start+size,size,header});start+=size;
    }
    return result;
  };
  const top=boxes(0,bytes.length),ftyp=top[0],moov=top.find((box)=>box.type==='moov');
  if(ftyp?.type!=='ftyp'||ftyp.end-ftyp.start<8||(ftyp.end-ftyp.start)%4||!moov||!top.some((box)=>box.type==='mdat'&&box.end>box.start))fail(415,'Use a complete MP4 video with video and media data.');
  const brands=[];for(let offset=ftyp.start;offset<ftyp.end;offset+=4)if(offset!==ftyp.start+4)brands.push(text(offset,4));
  if(!brands.some((brand)=>['isom','iso2','iso3','iso4','iso5','iso6','avc1','mp41','mp42','M4V ','dash'].includes(brand)))fail(415,'Use an MP4 video.');
  const movie=boxes(moov.start,moov.end);
  if(!movie.some((box)=>box.type==='mvhd'&&box.end-box.start>=20))fail(415,'Use a complete MP4 video.');
  const video=movie.filter((box)=>box.type==='trak').some((track)=>boxes(track.start,track.end).filter((box)=>box.type==='mdia').some((mdia)=>boxes(mdia.start,mdia.end).some((box)=>box.type==='hdlr'&&box.end-box.start>=12&&text(box.start+8,4)==='vide')));
  if(!video)fail(415,'The MP4 must contain a video track.');
}
function sniff(bytes) {
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return {mime:'image/jpeg',kind:'photo',limit:PHOTO_LIMIT};
  if (bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((value,index) => bytes[index] === value)) return {mime:'image/png',kind:'photo',limit:PHOTO_LIMIT};
  const ascii = (start,end) => String.fromCharCode(...bytes.subarray(start,end));
  if (bytes.length >= 12 && ascii(0,4) === 'RIFF' && ascii(8,12) === 'WEBP') return {mime:'image/webp',kind:'photo',limit:PHOTO_LIMIT};
  if (bytes.length >= 12 && ascii(4,8) === 'ftyp') return {mime:'video/mp4',kind:'video',limit:VIDEO_LIMIT};
  fail(415,'Upload a JPEG, PNG, WebP photo or MP4 video.');
}
async function upload(request,env,repository,shop,options) {
  if (!/^multipart\/form-data\s*;/i.test(request.headers.get('content-type') ?? '')) fail(415,'Upload a file using multipart form data.');
  if (!env.BUCKET?.put) fail(503,'Media storage is unavailable.');
  const body = await boundedBytes(request,UPLOAD_BODY_LIMIT);
  let form; try { form = await new Response(body,{headers:{'content-type':request.headers.get('content-type')}}).formData(); } catch { fail(400,'Invalid file upload.'); }
  const entries = [...form.entries()];
  if (entries.length !== 1 || entries[0][0] !== 'file' || typeof entries[0][1] === 'string') fail(400,'Upload exactly one file.');
  const file = entries[0][1];
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = validateMediaBytes(bytes);
  const id = newId();
  const media = {id,shop_id:shop.id,object_key:`${newId()}/${newId()}`,mime_type:type.mime,byte_size:bytes.length,kind:type.kind,created_at:stamp(options)};
  const date = nowDate(options); date.setUTCSeconds(0,0);
  if (!await repository.reserveUpload(media,date.toISOString())) fail(429,'Upload limit reached. Try later or use fewer assets.');
  try { await env.BUCKET.put(media.object_key,bytes,{httpMetadata:{contentType:type.mime}}); }
  catch { await repository.deleteMedia(id); fail(503,'Media storage is unavailable. Please try again.'); }
  return json({media:mediaView(media)},201);
}
function byteRange(header,size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return false;
  let start,end;
  if (!match[1]) { const suffix = Number(match[2]); if (!suffix) return false; start = Math.max(0,size - suffix); end = size - 1; }
  else { start = Number(match[1]); end = match[2] ? Number(match[2]) : size - 1; }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) return false;
  return {offset:start,length:Math.min(end,size - 1) - start + 1};
}
async function serveMedia(request,env,repository,id) {
  if (!ID.test(id)) fail(404,'Media not found.');
  const media = await repository.getMedia(id);
  if (!media) fail(404,'Media not found.');
  const published = await repository.isMediaPublished(id);
  if (!published) { const user = identity(request); const shop = user ? await repository.getShopByOwner(user.id) : null; if (!shop || shop.id !== media.shop_id) fail(404,'Media not found.'); }
  if (!env.BUCKET?.get) fail(503,'Media storage is unavailable.');
  const range = byteRange(request.headers.get('range'),media.byte_size);
  const headers = {'content-type':media.mime_type,'x-content-type-options':'nosniff','accept-ranges':'bytes','cache-control':'private, no-store','content-disposition':'inline','cross-origin-resource-policy':'same-origin'};
  // No public cache: withdrawing a published product must immediately withdraw its media too.
  if (range === false) return new Response(null,{status:416,headers:{...headers,'content-range':`bytes */${media.byte_size}`}});
  const object = await env.BUCKET.get(media.object_key,range ? {range} : undefined);
  if (!object) fail(404,'Media not found.');
  headers['content-length'] = String(range ? range.length : media.byte_size);
  if (range) headers['content-range'] = `bytes ${range.offset}-${range.offset + range.length - 1}/${media.byte_size}`;
  if (request.method === 'HEAD') return new Response(null,{status:range ? 206 : 200,headers});
  let body = object.body;
  if (range) {
    let bytes = new Uint8Array(object.arrayBuffer ? await object.arrayBuffer() : await new Response(body).arrayBuffer());
    if (bytes.byteLength === media.byte_size) bytes = bytes.slice(range.offset,range.offset + range.length);
    body = bytes;
  } else if (!body && object.arrayBuffer) body = await object.arrayBuffer();
  return new Response(body,{status:range ? 206 : 200,headers});
}

/** Identity headers are supplied by the Sites auth boundary; there is no alternate header or dev bypass. */
export async function handlePlatformRequest(request,env = {},options = {}) {
  try {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/platform\/?/,'').replace(/\/$/,'');
    const method = request.method.toUpperCase();
    if (['POST','PATCH','PUT','DELETE'].includes(method)) requireOrigin(request);
    if (path === 'session' && method === 'GET') {
      const user = identity(request);
      if (!user) return json({user:null,shop:null});
      const repository = options.repository ?? createD1Repository(env.DB);
      return json({user,shop:shopView(await repository.getShopByOwner(user.id))});
    }
    if (path === 'shop' || path === 'products' || path === 'uploads' || /^products\/[^/]+$/.test(path)) requireUser(request);
    const repository = options.repository ?? createD1Repository(env.DB);
    if (path === 'shop' && ['POST','PATCH'].includes(method)) {
      const user = requireUser(request);
      const existing = await repository.getShopByOwner(user.id);
      if (method === 'POST' && existing) fail(409,'You already have a shop.');
      if (method === 'PATCH' && !existing) fail(404,'Create your shop first.');
      const date = stamp(options);
      const shop = shopInput(await readJSON(request),existing ?? {id:newId(),owner_user_id:user.id,name:'',slug:'',instagram_handle:'',whatsapp_number:'',description:'',created_at:date});
      shop.updated_at = date;
      const saved = await repository[existing ? 'updateShop' : 'createShop'](shop);
      return json({shop:shopView(saved)},existing ? 200 : 201);
    }
    if (path === 'products' && method === 'GET') {
      const shop = await requireShop(request,repository);
      return json({products:await Promise.all((await repository.listProducts(shop.id)).map((item) => productView(item,repository)))});
    }
    if (path === 'products' && method === 'POST') {
      const shop = await requireShop(request,repository);
      if ((await repository.listProducts(shop.id)).length >= 500) fail(409,'Your shop has reached its product limit.');
      const date = stamp(options);
      const product = productInput(await readJSON(request),{id:newId(),shop_id:shop.id,title:'',description:'',price:'',sizes_json:'""',fabric:'',work:'',availability:'',colour:'',category:'',reel_url:'',photo_media_id:null,video_media_id:null,status:'draft',facts_confirmed:0,version:1,created_at:date,updated_at:date},false);
      await validateMediaBindings(product,repository); validatePublish(product,shop);
      const saved = await repository.createProduct(product);
      if (!saved) fail(409,'Your shop has reached its product limit.');
      return json({product:await productView(saved,repository)},201);
    }
    const productRoute = /^products\/([^/]+)$/.exec(path);
    if (productRoute && method === 'PATCH') {
      const shop = await requireShop(request,repository);
      const existing = await repository.getProduct(productRoute[1],shop.id);
      if (!existing) fail(404,'Product not found.');
      const data = await readJSON(request);
      if (!Number.isSafeInteger(data?.version) || data.version < 1) fail(400,'Include the product version when saving.');
      if (data.version !== existing.version) fail(409,'This product changed. Reload it before saving.');
      const product = productInput(data,existing,true); product.version += 1; product.updated_at = stamp(options);
      await validateMediaBindings(product,repository); validatePublish(product,shop);
      const saved = await repository.updateProduct(product,data.version);
      if (!saved) fail(409,'This product changed. Reload it before saving.');
      return json({product:await productView(saved,repository)});
    }
    if (path === 'uploads' && method === 'POST') return await upload(request,env,repository,await requireShop(request,repository),options);
    const publicRoute = /^shop\/([a-z0-9-]{3,64})$/.exec(path);
    if (publicRoute && method === 'GET') {
      const shop = await repository.getShopBySlug(publicRoute[1]);
      if (!shop) fail(404,'Shop not found.');
      return json({seller:{name:shop.name,handle:shop.instagram_handle,slug:shop.slug,whatsappNumber:shop.whatsapp_number,description:shop.description},products:(await repository.listProducts(shop.id,true)).map(publicProduct)});
    }
    const mediaRoute = /^media\/([^/]+)$/.exec(path);
    if (mediaRoute && ['GET','HEAD'].includes(method)) return await serveMedia(request,env,repository,mediaRoute[1]);
    fail(404,'Not found.');
  } catch (error) {
    if (error instanceof HttpError) return json({error:error.message},error.status);
    if (error instanceof RepositoryConflict) return json({error:'This shop address is already taken, or you already have a shop.'},409);
    return json({error:'The service is temporarily unavailable. Please try again.'},503);
  }
}
