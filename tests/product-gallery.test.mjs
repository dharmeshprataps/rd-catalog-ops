import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createD1Repository, createMemoryRepository } from '../platform/backend/repository.mjs';
import { handlePlatformRequest } from '../platform/backend/service.mjs';
import { shopReadModel } from '../platform/backend/storefront-bff.mjs';
import { validateStorefront } from '../preview/contract.js';
import { storedProductGallery } from '../platform/backend/product-gallery.mjs';

const origin='https://gallery.example';
const shop={id:randomUUID(),owner_user_id:'owner',slug:'gallery-shop',name:'Gallery shop',instagram_handle:'gallery',whatsapp_number:'919876543210',description:'',created_at:'2026-11-16',updated_at:'2026-11-16'};
const otherShop={...shop,id:randomUUID(),owner_user_id:'other',slug:'other-shop'};
const ids=Object.fromEntries(['front','back','detail','clip','clip2','foreign'].map(key=>[key,randomUUID()]));
const files=Object.entries(ids).map(([name,id])=>({id,shop_id:name==='foreign'?otherShop.id:shop.id,object_key:`private-${name}`,mime_type:name.startsWith('clip')?'video/mp4':'image/jpeg',byte_size:4,kind:name.startsWith('clip')?'video':'photo',created_at:'2026-11-16'}));
const facts={title:'Seller garment',price:'6000',sizes:'M, L',fabric:'Silk',work:'Embroidery',availability:'In stock',factsConfirmed:true,status:'published'};
const migrationRoot=new URL('../platform/hosted/drizzle/',import.meta.url);
const migrationFiles=(await readdir(migrationRoot)).filter(name=>name.endsWith('.sql')).sort();
const migrations=await Promise.all(migrationFiles.map(name=>readFile(new URL(name,migrationRoot),'utf8')));

async function fixture(t,mode){
  let db,DB,queryCount=0;
  if(mode==='sql'){
    db=new DatabaseSync(':memory:');db.exec(migrations.join('\n'));t.after(()=>db.close());
    DB={prepare(sql){let args=[];const statement={bind(...v){args=v;return statement;},async first(){queryCount++;return db.prepare(sql).get(...args)||null;},async all(){queryCount++;return{results:db.prepare(sql).all(...args)};},async run(){return statement.runSync();},runSync(){queryCount++;return{meta:{changes:db.prepare(sql).run(...args).changes}};}};return statement;},async batch(statements){queryCount++;db.exec('BEGIN IMMEDIATE');try{const result=statements.map(s=>s.runSync());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}};
    for(const s of [shop,otherShop]){const keys=Object.keys(s);db.prepare(`INSERT INTO shops(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...keys.map(key=>s[key]));}
    for(const file of files){const keys=Object.keys(file);db.prepare(`INSERT INTO media(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...keys.map(key=>file[key]));}
  }
  const repository=mode==='sql'?createD1Repository(DB):createMemoryRepository({shops:[shop,otherShop],media:files});
  const env={DB,BUCKET:{async get(){return{body:new Uint8Array([1,2,3,4])};}}};
  const options={repository,now:()=>new Date('2026-11-16T00:00:00Z')};
  const request=(path,{method='GET',data,user='owner'}={})=>handlePlatformRequest(new Request(`${origin}/api/platform/${path}`,{method,headers:{...user?{'oai-authenticated-user-id':user}:{},...method!=='GET'?{origin}:{},...data?{'content-type':'application/json'}:{}},...data?{body:JSON.stringify(data)}:{}}),env,options);
  const create=async data=>{const r=await request('products',{method:'POST',data});assert.equal(r.status,201,await r.clone().text());return(await r.json()).product;};
  const update=async(product,data)=>{const r=await request(`products/${product.id}`,{method:'PATCH',data:{version:product.version,...data}});assert.equal(r.status,200,await r.clone().text());return(await r.json()).product;};
  return{db,env,repository,request,create,update,resetQueries(){queryCount=0;},get queryCount(){return queryCount;}};
}

for(const mode of ['sql','memory']){
  test(`${mode}: photo-only products persist ordered galleries and selected covers through owner and fixed storefront views`,async t=>{
    const f=await fixture(t,mode);
    const draft=await f.create({title:'Photo-only outfit',photoMediaIds:[ids.front,ids.back,ids.detail],coverMediaId:ids.back});
    assert.equal(draft.status,'draft');assert.deepEqual(draft.photoMediaIds,[ids.front,ids.back,ids.detail]);assert.equal(draft.coverMediaId,ids.back);assert.equal(draft.photoMedia.id,ids.back);assert.equal(draft.videoMediaId,null);assert.deepEqual(draft.reels,[]);
    const live=await f.update(draft,facts);assert.equal(live.version,2);
    const model=await shopReadModel(shop.slug,f.env,{repository:f.repository,tryonCapability:async()=>({available:false,requiresSignIn:true})});
    validateStorefront(model,{mode:'shop',slug:shop.slug});assert.deepEqual(model.products[0].photos.map(p=>p.url),[ids.back,ids.front,ids.detail].map(id=>`/api/platform/media/${id}`));assert.deepEqual(model.products[0].reels,[]);
    const publicModel=await(await f.request('shop/gallery-shop',{user:null})).json();assert.equal(publicModel.products[0].photos.length,3);
    for(const key of ['photoMediaIds','coverMediaId','owner_user_id','object_key','photo_media_ids_json','reels_json'])assert.equal(JSON.stringify(publicModel).includes(key),false);
  });
  test(`${mode}: multiple videos and source links retain association and seller ordering`,async t=>{
    const f=await fixture(t,mode),reels=[{mediaId:ids.clip2,url:'https://instagram.com/reel/Gallery02/?tracking=1'},{url:'https://www.instagram.com/p/Gallery03/'},{mediaId:ids.clip}];
    let product=await f.create({...facts,photoMediaIds:[ids.front],reels});
    assert.equal(product.reels.length,3);assert.equal(product.reels[0].media.id,ids.clip2);assert.equal(product.reels[0].url,'https://www.instagram.com/reel/Gallery02/');assert.equal(product.videoMediaId,ids.clip2);assert.equal(product.reelUrl,product.reels[0].url);
    product=await f.update(product,{reels:[{mediaId:ids.clip},{mediaId:ids.clip2,url:'https://www.instagram.com/reel/Gallery02/'}],factsConfirmed:true});
    const model=await shopReadModel(shop.slug,f.env,{repository:f.repository,tryonCapability:async()=>({available:false})});assert.deepEqual(model.products[0].reels.map(r=>r.mediaUrl),[ids.clip,ids.clip2].map(id=>`/api/platform/media/${id}`));validateStorefront(model,{mode:'shop',slug:shop.slug});
  });
  test(`${mode}: legacy mirrors never pair a link-only primary Reel with a different gallery video`,async t=>{
    const f=await fixture(t,mode),urlA='https://www.instagram.com/reel/Gallery01/',urlB='https://www.instagram.com/reel/Gallery02/';
    let product=await f.create({...facts,reels:[{url:urlA},{mediaId:ids.clip,url:urlB}]});
    assert.equal(product.reelUrl,urlA);assert.equal(product.videoMediaId,null);assert.equal(product.videoMedia,null);assert.equal(product.reels[1].media.id,ids.clip);
    let stored=await f.repository.getProduct(product.id,shop.id);assert.equal(stored.reel_url,urlA);assert.equal(stored.video_media_id,null);
    product=await f.update(product,{videoMediaId:null,factsConfirmed:true});assert.equal(product.reels[1].mediaId,ids.clip);assert.equal(product.reelUrl,urlA);assert.equal(product.videoMediaId,null);
    product=await f.update(product,{reels:[{mediaId:ids.clip},{url:urlA}],factsConfirmed:true});assert.equal(product.reelUrl,'');assert.equal(product.videoMediaId,ids.clip);assert.equal(product.videoMedia.id,ids.clip);
    stored=await f.repository.getProduct(product.id,shop.id);assert.equal(stored.reel_url,'');assert.equal(stored.video_media_id,ids.clip);
    const legacyPublic=(await(await f.request('shop/gallery-shop',{user:null})).json()).products[0];assert.equal(legacyPublic.reelUrl,'');assert.equal(legacyPublic.reels[0].url,undefined);assert.equal(legacyPublic.reels[1].url,urlA);
  });
  test(`${mode}: gallery validation rejects wrong owners, kinds, duplicates, invalid covers and oversized payloads atomically`,async t=>{
    const f=await fixture(t,mode);
    const invalid=[{photoMediaIds:[ids.foreign]},{photoMediaIds:[ids.clip]},{reels:[{mediaId:ids.front}]},{photoMediaIds:[ids.front,ids.front]},{photoMediaIds:[ids.front],coverMediaId:ids.back},{photoMediaIds:'not-an-array'},{photoMediaIds:[randomUUID()]},{photoMediaIds:Array.from({length:25},()=>randomUUID())},{reels:Array.from({length:13},(_,i)=>({url:`https://instagram.com/reel/Gallery${i}/`}))},{reels:[{mediaId:ids.clip},{mediaId:ids.clip}]},{reels:[{url:'https://instagram.com/reel/Gallery01/'},{url:'https://instagram.com/p/Gallery01/'}]},{reels:[{url:'https://evil.example/reel/Gallery01/'}]},{reels:[{}]},{reels:[{mediaId:ids.clip,objectKey:'private'}]},{reels:null},{coverMediaId:ids.front}];
    for(const data of invalid){const response=await f.request('products',{method:'POST',data});assert.equal(response.status,400,JSON.stringify(data));}
    assert.equal((await f.repository.listProducts(shop.id)).length,0);
    const product=await f.create({photoMediaIds:[ids.front,ids.back]});const failed=await f.request(`products/${product.id}`,{method:'PATCH',data:{version:1,photoMediaIds:[ids.detail,ids.foreign]}});assert.equal(failed.status,400);const unchanged=await f.repository.getProduct(product.id,shop.id);assert.equal(unchanged.version,1);assert.deepEqual(storedProductGallery(unchanged).photoMediaIds,[ids.front,ids.back]);
  });
  test(`${mode}: stale and legacy edits preserve the extra gallery while explicit arrays remove items`,async t=>{
    const f=await fixture(t,mode);let product=await f.create({title:'Original',photoMediaIds:[ids.front,ids.back],reels:[{mediaId:ids.clip,url:'https://instagram.com/reel/Gallery01/'},{mediaId:ids.clip2,url:'https://instagram.com/reel/Gallery02/'}]});
    product=await f.update(product,{title:'Edited only'});assert.deepEqual(product.photoMediaIds,[ids.front,ids.back]);assert.equal(product.reels.length,2);
    product=await f.update(product,{photoMediaId:ids.detail,videoMediaId:null});assert.deepEqual(product.photoMediaIds,[ids.detail,ids.back]);assert.equal(product.reels.length,2);assert.equal(product.reels[0].mediaId,undefined);assert.equal(product.reels[1].mediaId,ids.clip2);
    const stale=await f.request(`products/${product.id}`,{method:'PATCH',data:{version:1,photoMediaIds:[]}});assert.equal(stale.status,409);assert.deepEqual((await f.repository.getProduct(product.id,shop.id)).photo_media_ids_json,JSON.stringify([ids.detail,ids.back]));
    product=await f.update(product,{photoMediaIds:[],reels:[],coverMediaId:null});assert.equal(product.photoMediaId,null);assert.equal(product.videoMediaId,null);assert.equal(product.reelUrl,'');assert.deepEqual(product.photos,[]);assert.deepEqual(product.reels,[]);
  });
  test(`${mode}: secondary gallery media is private until publication and withdraws when removed or archived`,async t=>{
    const f=await fixture(t,mode);let product=await f.create({photoMediaIds:[ids.front,ids.back],reels:[{mediaId:ids.clip},{mediaId:ids.clip2}]});
    for(const id of [ids.front,ids.back,ids.clip,ids.clip2])assert.equal((await f.request(`media/${id}`,{user:null})).status,404);
    product=await f.update(product,facts);
    for(const id of [ids.front,ids.back,ids.clip,ids.clip2])assert.equal((await f.request(`media/${id}`,{user:null})).status,200);
    const otherReference=await f.create({...facts,photoMediaIds:[ids.back]});
    product=await f.update(product,{photoMediaIds:[ids.front],reels:[{mediaId:ids.clip}],factsConfirmed:true});assert.equal((await f.request(`media/${ids.clip2}`,{user:null})).status,404);assert.equal((await f.request(`media/${ids.back}`,{user:null})).status,200);
    await f.update(otherReference,{status:'archived'});assert.equal((await f.request(`media/${ids.back}`,{user:null})).status,404);
    await f.update(product,{status:'archived'});assert.equal((await f.request(`media/${ids.front}`,{user:null})).status,404);assert.equal((await f.request(`media/${ids.front}`)).status,200);assert.equal((await f.request(`media/${ids.front}`,{user:'other'})).status,404);
  });
}

test('gallery migration preserves old rows without publishing or losing their primary source',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(migrations.slice(0,5).join('\n'));
  db.prepare('INSERT INTO shops(id,owner_user_id,slug,name,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(shop.id,'owner',shop.slug,shop.name,'before','before');
  db.prepare('INSERT INTO media(id,shop_id,object_key,mime_type,byte_size,kind,created_at) VALUES(?,?,?,?,?,?,?)').run(ids.front,shop.id,'old-key','image/jpeg',4,'photo','before');
  const id=randomUUID();db.prepare('INSERT INTO products(id,shop_id,title,photo_media_id,reel_url,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id,shop.id,'Old private garment',ids.front,'https://www.instagram.com/reel/Gallery01/','draft','before','before');
  db.exec(migrations[5]);const row=db.prepare('SELECT * FROM products WHERE id=?').get(id);assert.equal(row.status,'draft');assert.equal(row.photo_media_ids_json,'[]');assert.equal(row.reels_json,'[]');assert.deepEqual(storedProductGallery(row),{photoMediaIds:[ids.front],coverMediaId:ids.front,reels:[{url:'https://www.instagram.com/reel/Gallery01/'}]});
});
test('D1 public media authorization checks exact JSON IDs and matching tenant even for corrupted rows',async t=>{
  const f=await fixture(t,'sql'),product=await f.create({...facts,photoMediaIds:[ids.front]});
  f.db.prepare('UPDATE products SET photo_media_ids_json=?,reels_json=?,photo_media_id=NULL WHERE id=?').run(JSON.stringify([ids.foreign,{id:ids.back},`${ids.back}-suffix`]),JSON.stringify(['invalid',{mediaId:ids.foreign}]),product.id);
  assert.equal(await f.repository.isMediaPublished(ids.foreign),false);assert.equal(await f.repository.isMediaPublished(ids.back),false);assert.equal((await f.request(`media/${ids.foreign}`,{user:null})).status,404);
  f.db.prepare('UPDATE products SET photo_media_ids_json=?,reels_json=? WHERE id=?').run('bad json','bad json',product.id);assert.equal(await f.repository.isMediaPublished(ids.back),false);
});
test('36-media saves and 500-product listings use bounded database queries rather than one query per asset or product',async t=>{
  const f=await fixture(t,'sql');
  const photos=Array.from({length:24},()=>randomUUID()),videos=Array.from({length:12},()=>randomUUID());
  for(const [kind,list]of [['photo',photos],['video',videos]])for(const id of list)f.db.prepare('INSERT INTO media(id,shop_id,object_key,mime_type,byte_size,kind,created_at) VALUES(?,?,?,?,?,?,?)').run(id,shop.id,id,kind==='photo'?'image/jpeg':'video/mp4',4,kind,'before');
  f.resetQueries();const product=await f.create({photoMediaIds:photos,reels:videos.map(mediaId=>({mediaId}))});assert.equal(product.photos.length,24);assert.equal(product.reels.length,12);assert.ok(f.queryCount<=6,`full gallery create used ${f.queryCount} queries`);
  const row=await f.repository.getProduct(product.id,shop.id),keys=Object.keys(row),statement=f.db.prepare(`INSERT INTO products(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`);
  for(let i=1;i<500;i++)statement.run(...keys.map(key=>key==='id'?randomUUID():row[key]));
  f.resetQueries();const response=await f.request('products');assert.equal(response.status,200);assert.equal((await response.json()).products.length,500);assert.ok(f.queryCount<=4,`500 product list used ${f.queryCount} queries`);
});
