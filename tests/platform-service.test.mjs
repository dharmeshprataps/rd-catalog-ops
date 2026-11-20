import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePlatformRequest, canonicalReelUrl } from '../platform/backend/service.mjs';
import { deflateSync } from 'node:zlib';
import { createMemoryRepository, createD1Repository } from '../platform/backend/repository.mjs';

const base = 'https://catalog.example';
const user = 'stable-owner-a';
const other = 'stable-owner-b';
function crc32(bytes) { let crc = 0xFFFFFFFF; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1)); } return (crc ^ 0xFFFFFFFF) >>> 0; }
function chunk(type,data) { const name=Buffer.from(type),header=Buffer.alloc(4),crc=Buffer.alloc(4);header.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([name,data])));return Buffer.concat([header,name,data,crc]); }
function makePng(width=32,height=32) {const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;const rows=Buffer.alloc(height*(width*3+1),127);for(let row=0;row<height;row++)rows[row*(width*3+1)]=0;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);}
const png=makePng();
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAIKADAAQAAAABAAAAIAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAIAAgAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAv/aAAwDAQACEQMRAD8AjooooAKKKKAP/9COiiigAooooA//2Q==','base64');
const box=(type,body)=>{const header=Buffer.alloc(8);header.writeUInt32BE(body.length+8);header.write(type,4);return Buffer.concat([header,body]);};
const handler=Buffer.alloc(12);handler.write('vide',8);
const mp4=Buffer.concat([box('ftyp',Buffer.from('isom\0\0\0\0mp42','binary')),box('moov',Buffer.concat([box('mvhd',Buffer.alloc(20)),box('trak',box('mdia',box('hdlr',handler)))])),box('mdat',Buffer.from([1,2,3,4]))]);
function fixture(seed) {
  const repository = createMemoryRepository(seed);
  const objects = new Map();
  const BUCKET = {
    async put(key,body,options) { objects.set(key,{bytes:new Uint8Array(body),options}); },
    async get(key,options) {
      const item = objects.get(key); if (!item) return null;
      const bytes = options?.range ? item.bytes.slice(options.range.offset,options.range.offset + options.range.length) : item.bytes;
      return {body:bytes,arrayBuffer:async () => bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset + bytes.byteLength)};
    },
  };
  const env = {BUCKET};
  const options = {repository,now:() => new Date('2026-11-15T00:00:00Z')};
  const request = async (path,{method='GET',id=user,email='seller@example.com',data,body,origin=base,headers={}} = {}) => {
    const allHeaders = {...headers};
    if (id) { allHeaders['oai-authenticated-user-id'] = id; if (email) allHeaders['oai-authenticated-user-email'] = email; }
    if (method !== 'GET' && method !== 'HEAD' && origin !== null) allHeaders.origin = origin;
    if (data !== undefined) { allHeaders['content-type'] = 'application/json'; body = JSON.stringify(data); }
    return handlePlatformRequest(new Request(`${base}/api/platform/${path}`,{method,headers:allHeaders,body}),env,options);
  };
  const shop = async (id=user,slug='test-shop',fields={}) => {
    const response = await request('shop',{method:'POST',id,data:{name:'Test Shop',slug,whatsappNumber:'919876543210',...fields}});
    assert.equal(response.status,201,await response.clone().text()); return (await response.json()).shop;
  };
  const product = async (fields={},id=user) => {
    const response = await request('products',{method:'POST',id,data:fields});
    assert.equal(response.status,201,await response.clone().text()); return (await response.json()).product;
  };
  const upload = async (bytes=jpeg,id=user,type='image/jpeg') => {
    const form = new FormData(); form.append('file',new Blob([bytes],{type}),'seller-original.jpg');
    return request('uploads',{method:'POST',id,body:form});
  };
  const uploaded = async (...args) => { const response = await upload(...args); assert.equal(response.status,201,await response.clone().text()); return (await response.json()).media; };
  return {repository,objects,env,options,request,shop,product,upload,uploaded};
}
const publishFacts = {title:'Seller-confirmed dress',price:'2499',sizes:['M','L'],fabric:'Cotton',work:'Printed',availability:'In stock',reelUrl:'https://www.instagram.com/reel/Abc123_/?utm_source=share',factsConfirmed:true,status:'published'};

test('anonymous session is public; every owner API requires a stable platform identity',async () => {
  const f=fixture();
  assert.deepEqual(await (await f.request('session',{id:null})).json(),{user:null,shop:null,shops:[]});
  for (const [path,method,data] of [['products','GET'],['products','POST',{}],['products/id','PATCH',{version:1}],['shop','POST',{name:'X',slug:'xxx'}],['uploads','POST']]) {
    assert.equal((await f.request(path,{method,id:null,data})).status,401);
  }
  assert.equal((await handlePlatformRequest(new Request(`${base}/api/platform/products`),{})).status,401);
  const spoof = new Request(`${base}/api/platform/products`,{headers:{'x-user-id':user,'x-dev-user':user}});
  assert.equal((await handlePlatformRequest(spoof,f.env,f.options)).status,401);
});

test('ownership uses stable IDs and never email; all public responses omit owner and account details',async () => {
  const f=fixture(); const shop = await f.shop();
  const sameId = await (await f.request('session',{email:'changed@example.com'})).json();
  assert.equal(sameId.shop.id,shop.id); assert.equal(sameId.user.id,user);
  const sameEmail = await (await f.request('session',{id:other,email:'seller@example.com'})).json();
  assert.equal(sameEmail.shop,null);
  await f.shop(other,'second-shop');
  const first = await f.product({title:'Private draft'});
  assert.equal((await f.request(`products/${first.id}`,{method:'PATCH',id:other,data:{version:1,title:'Stolen'}})).status,404);
  const publicData = await (await f.request('shop/test-shop',{id:null})).json();
  assert.deepEqual(publicData.products,[]);
  assert.equal(JSON.stringify(publicData).includes(user),false); assert.equal(JSON.stringify(publicData).includes('seller@example.com'),false);
});

test('shop creation is unique per owner and slug; updates preserve ownership',async () => {
  const f=fixture(); const shop=await f.shop();
  assert.equal((await f.request('shop',{method:'POST',data:{name:'Other',slug:'other-shop'}})).status,409);
  assert.equal((await f.request('shop',{method:'POST',id:other,data:{name:'Other',slug:'test-shop'}})).status,409);
  const update = await f.request('shop',{method:'PATCH',data:{description:'A seller description',slug:'updated-shop'}});
  assert.equal(update.status,200); assert.equal((await update.json()).shop.id,shop.id);
  assert.equal((await f.request('shop/test-shop',{id:null})).status,404);
});

test('same-origin Origin is mandatory for all mutations; no CORS permission is exposed',async () => {
  const f=fixture();
  for (const origin of [null,'https://evil.example','null',`${base}.evil.example`]) {
    const response = await f.request('shop',{method:'POST',origin,data:{name:'X',slug:'xxx'}});
    assert.equal(response.status,403); assert.equal(response.headers.get('access-control-allow-origin'),null);
  }
  assert.equal((await f.request('shop',{method:'POST',data:{name:'X',slug:'xxx'},headers:{'sec-fetch-site':'cross-site'}})).status,403);
  assert.equal((await f.request('shop',{method:'POST',body:'name=test',headers:{'content-type':'text/plain'}})).status,415);
});

test('WhatsApp, handles, slugs, HTML text, field lengths and unknown keys are validated',async () => {
  const f=fixture();
  for (const whatsappNumber of ['123','+919876543210','0123456789','91987abc210','9'.repeat(16)]) {
    assert.equal((await f.request('shop',{method:'POST',data:{name:'X',slug:'valid-shop',whatsappNumber}})).status,400);
  }
  for (const fields of [{slug:'BAD / slug'},{instagramHandle:'@wrong'},{name:'<script>alert(1)</script>'},{name:'x'.repeat(101)},{ownerUserId:other}]) {
    assert.equal((await f.request('shop',{method:'POST',data:{name:'X',slug:'valid-shop',...fields}})).status,400);
  }
  await f.shop();
  for (const data of [{title:'<img src=x>'},{title:'x'.repeat(161)},{owner_user_id:other},{factsConfirmed:'true'},{sizes:[{}]}]) {
    assert.equal((await f.request('products',{method:'POST',data})).status,400);
  }
});

test('drafts allow partial facts; publish requires explicit confirmed facts, source and WhatsApp',async () => {
  const f=fixture(); await f.shop(user,'test-shop',{whatsappNumber:''});
  const draft=await f.product({title:'Incomplete'}); assert.equal(draft.status,'draft'); assert.equal(draft.version,1);
  assert.equal((await f.request('products',{method:'POST',data:publishFacts})).status,400);
  await f.request('shop',{method:'PATCH',data:{whatsappNumber:'919876543210'}});
  for (const field of ['title','price','sizes','fabric','work','availability','reelUrl','factsConfirmed']) {
    const data = {...publishFacts}; delete data[field];
    assert.equal((await f.request('products',{method:'POST',data})).status,400,field);
  }
  const published=await f.product(publishFacts); assert.equal(published.sizes,'M, L'); assert.equal(published.reelUrl,'https://www.instagram.com/reel/Abc123_/');
  const response=await f.request('shop/test-shop',{id:null}); const {seller,products}=await response.json();
  assert.equal(seller.whatsappNumber,'919876543210'); assert.equal(products.length,1); assert.equal(products[0].id,published.id);
  for (const field of ['shop_id','factsConfirmed','version','status','photoMediaId','videoMediaId']) assert.equal(Object.hasOwn(products[0],field),false);
  assert.deepEqual(products[0].design.uncertainties,[]);
});

test('optimistic versions reject stale writes and changing published facts requires fresh confirmation',async () => {
  const f=fixture(); await f.shop(); const p=await f.product(publishFacts);
  assert.equal((await f.request(`products/${p.id}`,{method:'PATCH',data:{title:'Changed',version:1}})).status,400);
  const save=await f.request(`products/${p.id}`,{method:'PATCH',data:{title:'Changed',factsConfirmed:true,version:1}});
  assert.equal(save.status,200); assert.equal((await save.json()).product.version,2);
  assert.equal((await f.request(`products/${p.id}`,{method:'PATCH',data:{title:'Stale',factsConfirmed:true,version:1}})).status,409);
  assert.equal((await f.request(`products/${p.id}`,{method:'PATCH',data:{title:'No version'}})).status,400);
  assert.equal((await f.request(`products/${p.id}`,{method:'PATCH',data:{status:'archived',version:2}})).status,200);
  assert.deepEqual((await (await f.request('shop/test-shop',{id:null})).json()).products,[]);
});

test('Reel links are canonical https Instagram content links, without tracking or remote downloads',async () => {
  for (const input of ['https://instagram.com/reel/Abc123/?utm_source=a#fragment','https://www.instagram.com/reel/Abc123/']) assert.equal(canonicalReelUrl(input),'https://www.instagram.com/reel/Abc123/');
  for (const input of ['http://instagram.com/reel/Abc123/','https://evil.example/reel/Abc123/','https://instagram.com.evil.example/reel/Abc123/','https://instagram.com/profile/','https://instagram.com:444/reel/Abc123/','https://user:pass@instagram.com/reel/Abc123/','https://instagram.com/reel/../secrets']) assert.throws(() => canonicalReelUrl(input));
  const f=fixture(); await f.shop(); const p=await f.product({reelUrl:'https://instagram.com/p/Abc123?igsh=xyz'}); assert.equal(p.reelUrl,'https://www.instagram.com/p/Abc123/'); assert.equal(f.objects.size,0);
});

test('uploads sniff bytes, ignore original filenames, validate kinds and require owner bindings',async () => {
  const f=fixture(); await f.shop(); await f.shop(other,'other-shop');
  for (const [bytes,mime,kind] of [[jpeg,'image/jpeg','photo'],[png,'image/png','photo'],[mp4,'video/mp4','video']]) {
    const media=await f.uploaded(bytes,user,'application/octet-stream');
    assert.equal(media.mimeType,mime); assert.equal(media.kind,kind); assert.equal(media.size,bytes.length);
    assert.equal(media.url,`/api/platform/media/${media.id}`);
    assert.equal([...f.objects.keys()].some((key) => key.includes('seller-original')),false);
  }
  assert.equal((await f.upload(new TextEncoder().encode('<svg onload="alert(1)"></svg>'),user,'image/jpeg')).status,415);
  assert.equal((await f.upload(new Uint8Array(),user,'video/mp4')).status,415);
  for(const bytes of [new Uint8Array([255,216,255,224,1,2,3,4]),png.subarray(0,10),mp4.subarray(0,20),makePng(1,1)]) assert.equal((await f.upload(bytes)).status,415);
  const media=await f.uploaded();
  assert.equal((await f.request('products',{method:'POST',id:other,data:{photoMediaId:media.id}})).status,400);
  assert.equal((await f.request('products',{method:'POST',data:{videoMediaId:media.id}})).status,400);
  assert.equal((await f.request('products',{method:'POST',data:{photoMediaId:'does-not-exist'}})).status,400);
  const p=await f.product({photoMediaId:media.id}); assert.equal(p.photoMedia.id,media.id);
});

test('unpublished media is owner-only; publication grants access only while currently referenced',async () => {
  const f=fixture(); await f.shop(); await f.shop(other,'other-shop');
  const media=await f.uploaded(); const path=`media/${media.id}`;
  for (const id of [null,other]) assert.equal((await f.request(path,{id})).status,404);
  assert.equal((await f.request(path)).status,200);
  const p=await f.product({...publishFacts,reelUrl:'',photoMediaId:media.id});
  assert.equal((await f.request(path,{id:null})).status,200);
  const snapshot=await (await f.request('shop/test-shop',{id:null})).json(); assert.deepEqual(snapshot.products[0].photos,[{url:`/api/platform/${path}`}]);
  await f.request(`products/${p.id}`,{method:'PATCH',data:{status:'draft',version:1}});
  assert.equal((await f.request(path,{id:null})).status,404); assert.equal((await f.request(path)).status,200);
});

test('media responses use safe MIME, nosniff, byte ranges and HEAD with no response body',async () => {
  const f=fixture(); await f.shop(); const media=await f.uploaded(); const path=`media/${media.id}`;
  const full=await f.request(path); assert.equal(full.headers.get('content-type'),'image/jpeg'); assert.equal(full.headers.get('x-content-type-options'),'nosniff'); assert.equal(full.headers.get('cache-control'),'private, no-store'); assert.deepEqual(new Uint8Array(await full.arrayBuffer()),new Uint8Array(jpeg));
  const range=await f.request(path,{headers:{range:'bytes=2-4'}}); assert.equal(range.status,206); assert.equal(range.headers.get('content-range'),`bytes 2-4/${jpeg.length}`); assert.deepEqual(new Uint8Array(await range.arrayBuffer()),new Uint8Array(jpeg.slice(2,5)));
  const suffix=await f.request(path,{headers:{range:'bytes=-2'}}); assert.deepEqual(new Uint8Array(await suffix.arrayBuffer()),new Uint8Array(jpeg.slice(-2)));
  for (const range of [`bytes=${jpeg.length+1}-${jpeg.length+2}`,'bytes=2-1','bytes=0-1,4-5','bytes=-0','garbage']) assert.equal((await f.request(path,{headers:{range}})).status,416);
  const head=await f.request(path,{method:'HEAD'}); assert.equal(head.status,200); assert.equal(head.headers.get('content-length'),String(jpeg.length)); assert.equal((await head.arrayBuffer()).byteLength,0);
});

test('upload body and photo limits are enforced before accepting an asset; multipart is strict',async () => {
  const f=fixture(); await f.shop();
  const photo = new Uint8Array(8*1024*1024+1); photo.set(jpeg);
  assert.equal((await f.upload(photo)).status,413); assert.equal(f.objects.size,0);
  const response=await f.request('uploads',{method:'POST',body:'too big',headers:{'content-type':'multipart/form-data; boundary=x','content-length':String(26*1024*1024)}}); assert.equal(response.status,413);
  const form=new FormData(); form.append('file',new Blob([jpeg]),'one.jpg'); form.append('other','unexpected'); assert.equal((await f.request('uploads',{method:'POST',body:form})).status,400);
  assert.equal((await f.request('uploads',{method:'POST',data:{url:'https://example.com/file.mp4'}})).status,415);
});

test('actual streamed bytes are bounded even without or despite an understated Content-Length',async () => {
  const f=fixture(); await f.shop();
  let cancelled=false;
  const stream=new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(1024*1024));},cancel(){cancelled=true;}});
  const request=new Request(`${base}/api/platform/uploads`,{method:'POST',headers:{origin:base,'oai-authenticated-user-id':user,'content-type':'multipart/form-data; boundary=x','content-length':'1'},body:stream,duplex:'half'});
  const response=await handlePlatformRequest(request,f.env,f.options); assert.equal(response.status,413); assert.equal(cancelled,true); assert.equal(f.objects.size,0);
});

test('upload rate, asset count and total bytes are capped per shop',async () => {
  const f=fixture(); await f.shop();
  for(let i=0;i<20;i++) assert.equal((await f.upload()).status,201);
  assert.equal((await f.upload()).status,429);
  await f.shop(other,'other-shop'); assert.equal((await f.upload(jpeg,other)).status,201);
  const shop=await f.repository.getShopByOwner(user);
  const seedMedia=Array.from({length:100},(_,i)=>({id:`seed-${i}`,shop_id:shop.id,byte_size:1,kind:'photo',mime_type:'image/jpeg',object_key:`key-${i}`,created_at:'2026-11-15T00:00:00Z'}));
  const capped=fixture({shops:[shop],media:seedMedia}); assert.equal((await capped.upload()).status,429);
  const bytes=fixture({shops:[shop],media:[{...seedMedia[0],byte_size:250*1024*1024}]}); assert.equal((await bytes.upload()).status,429);
});

test('storage failures release reservations and return no underlying error details',async () => {
  const f=fixture(); await f.shop(); f.env.BUCKET.put=async()=>{throw new Error('SECRET bucket SQL private');};
  const response=await f.upload(); assert.equal(response.status,503); assert.equal((await response.text()).includes('SECRET'),false);
  const failing=await handlePlatformRequest(new Request(`${base}/api/platform/session`,{headers:{'oai-authenticated-user-id':user}}),{}, {repository:{getShopByOwner:async()=>{throw new Error('SELECT secret from tokens');}}});
  assert.equal(failing.status,503); assert.equal((await failing.text()).includes('SELECT'),false);
});

test('D1 adapter binds tenant IDs and versions; quota reservation is a transactional conditional insert',async () => {
  const calls=[];
  const db={prepare(sql){const call={sql,values:[]};calls.push(call);return{bind(...values){call.values=values;return this;},async first(){return null;},async all(){return {results:[]};},async run(){return {meta:{changes:1}};}};},async batch(statements){calls.push({batch:statements.length}); return statements.map(()=>({meta:{changes:1}}));}};
  const repo=createD1Repository(db);
  await repo.getShopByOwner("owner' OR 1=1 --"); await repo.getProduct('product','shop');
  assert.match(calls[0].sql,/owner_user_id = \?/); assert.equal(calls[0].sql.includes('OR 1=1'),false); assert.equal(calls[0].values[0],"owner' OR 1=1 --");
  assert.match(calls[1].sql,/id = \? AND shop_id = \?/);
  await repo.updateProduct({id:'p',shop_id:'s',version:3},2); assert.match(calls[2].sql,/AND version = \?/); assert.deepEqual(calls[2].values.slice(-3),['p','s',2]);
  await repo.reserveUpload({id:'m',shop_id:'s',object_key:'opaque',mime_type:'image/jpeg',byte_size:8,kind:'photo',created_at:'now'},'minute');
  assert.match(calls[3].sql,/COUNT\(\*\).*< 100/); assert.match(calls[3].sql,/262144000/); assert.deepEqual(calls.at(-1),{batch:2});
  assert.equal(calls.some((call)=>/CREATE|ALTER/.test(call.sql ?? '')),false);
});
