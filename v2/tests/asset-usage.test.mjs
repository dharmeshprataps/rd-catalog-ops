import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {png,mp4} from './media-fixtures.mjs';

async function setup(t){
 const f=await fixture(t);f.setTime(Date.now());
 const response=await f.signup(),cookie=f.cookies(response),identity=await response.json();
 const api=(path,options={})=>handleV2(f.request(path,options),f.env);
 const call=(tail='',options={})=>api(`shops/${identity.shop.id}${tail?'/'+tail:''}`,{cookie,...options});
 let colour=10;
 const photo=(shopId=identity.shop.id)=>putAsset(f.env,shopId,{bytes:png({colour:colour++}),provenance:'seller_upload'});
 const create=async data=>{
  const response=await call('products',{method:'POST',data:{title:'Saved dress',...data}});
  assert.equal(response.status,201,await response.clone().text());return(await response.json()).product;
 };
 const patch=async(product,data)=>{
  const response=await call('products/'+product.id,{method:'PATCH',data:{expectedVersion:product.version,...data}});
  assert.equal(response.status,200,await response.clone().text());return(await response.json()).product;
 };
 const usage=async(options={})=>{
  const response=await call('assets?includeUsage=1',options);
  assert.equal(response.status,200,await response.clone().text());return(await response.json()).assets;
 };
 const state=()=>Object.fromEntries(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all().map(({name})=>[name,f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
 return{...f,...identity,cookie,api,call,photo,create,patch,usage,state};
}
const stripUsage=assets=>assets.map(({productUsage,...asset})=>asset);
const projection=product=>({id:product.id,title:product.title,status:product.status});

test('usage augments the same ordered saved files with current draft/active galleries, deterministic names and no duplicate originals',async t=>{
 const f=await setup(t),shared=await f.photo(),unused=await f.photo(),video=await putAsset(f.env,f.shop.id,{bytes:mp4()});
 const lower=await f.create({title:'alpha',media:[{assetId:shared.id,altText:'Product-specific private caption.'}]}),upper=await f.create({title:'Alpha',status:'active',media:[{assetId:shared.id},{assetId:video.id}],coverAssetId:shared.id});
 await f.create({title:'Archived excluded title',status:'archived',media:[{assetId:shared.id}]});
 f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(unused.id);
 f.bucket.failPut=true;
 await assert.rejects(putAsset(f.env,f.shop.id,{bytes:png({colour:100})}),/Simulated bucket failure/);
 f.bucket.failPut=false;
 const plain=(await(await f.call('assets')).json()).assets,before=f.state(),assets=await f.usage(),mapped=new Map(assets.map(asset=>[asset.id,asset]));
 assert.deepEqual(stripUsage(assets),plain);
 assert.deepEqual(mapped.get(shared.id).productUsage,[projection(upper),projection(lower)]);
 assert.deepEqual(mapped.get(video.id).productUsage,[projection(upper)]);
 assert.deepEqual(mapped.get(unused.id).productUsage,[]);
 assert.equal(mapped.get(shared.id).productUsage.some(product=>Object.hasOwn(product,'media')||Object.hasOwn(product,'description')),false);
 assert.equal(JSON.stringify(assets).includes('Product-specific private caption.'),false);
 assert.equal(new Set(mapped.get(shared.id).productUsage.map(product=>product.id)).size,2);
 assert.deepEqual(f.state(),before);
 assert.equal(plain.some(asset=>Object.hasOwn(asset,'productUsage')),false);
 assert.equal(assets.some(asset=>asset.id===f.db.prepare("SELECT id FROM v2_assets WHERE validation_status='uploading'").get().id),false);
});

test('empty libraries are readable and malformed usage selectors fail explicitly without changing the ordinary assets contract',async t=>{
 const f=await setup(t),before=f.state();
 assert.deepEqual(await f.usage(),[]);
 for(const query of ['includeUsage=','includeUsage=0','includeUsage=true','includeUsage=01','includeUsage=1&includeUsage=1','includeUsage=1&includeUsage=0']){
  const response=await f.call('assets?'+query);
  assert.equal(response.status,400,query);assert.equal((await response.json()).error.code,'invalid_usage_options');
 }
 assert.deepEqual((await(await f.call('assets?unrelated=unchanged')).json()).assets,[]);
 assert.deepEqual(f.state(),before);
});

test('usage follows explicit save, attachment removal, archive/restore and sharing without treating old publications or branding as gallery usage',async t=>{
 const f=await setup(t),photo=await f.photo();
 const unused=f.state();assert.deepEqual((await f.usage())[0].productUsage,[]);assert.deepEqual(f.state(),unused,'Inspecting/cancelling an unsaved selection creates no association.');
 let product=await f.create({title:'Saved draft dress',media:[{assetId:photo.id}]});
 assert.deepEqual((await f.usage())[0].productUsage,[projection(product)]);
 product=await f.patch(product,{title:'Published dress name',status:'active'});
 let shop=(await(await f.call()).json()).shop;
 assert.equal((await f.call('',{method:'PATCH',data:{expectedVersion:shop.draftVersion,whatsappNumber:'919876543210'}})).status,200);
 shop=(await(await f.call()).json()).shop;
 assert.equal((await f.call('publish',{method:'POST',data:{expectedVersion:shop.draftVersion}})).status,200);
 assert.deepEqual((await f.usage())[0].productUsage,[projection(product)]);
 const live=(await(await f.api('storefront/'+f.shop.slug)).json()).storefront;
 assert.equal(JSON.stringify(live).includes('productUsage'),false);
 product=await f.patch(product,{status:'draft',media:[],coverAssetId:null});
 shop=(await(await f.call()).json()).shop;
 assert.equal((await f.call('',{method:'PATCH',data:{expectedVersion:shop.draftVersion,logoAssetId:photo.id,heroAssetId:photo.id}})).status,200);
 assert.deepEqual((await f.usage())[0].productUsage,[]);
 assert.equal((await(await f.api('storefront/'+f.shop.slug)).json()).storefront.products[0].media[0].id,photo.id,'An old published image is not current product-gallery usage.');
 product=await f.patch(product,{media:[{assetId:photo.id}],coverAssetId:photo.id});
 const shared=await f.create({title:'Another current dress',media:[{assetId:photo.id}]});
 assert.equal((await f.usage())[0].productUsage.length,2);
 product=await f.patch(product,{status:'archived'});
 assert.deepEqual((await f.usage())[0].productUsage,[projection(shared)]);
 product=await f.patch(product,{status:'draft'});
 assert.equal((await f.usage())[0].productUsage.length,2);
 await f.patch(shared,{media:[],coverAssetId:null});
 assert.deepEqual((await f.usage())[0].productUsage,[projection(product)]);
});

test('viewers may inspect usage but anonymous, foreign and revoked identities cannot read shop product names',async t=>{
 const f=await setup(t),photo=await f.photo(),product=await f.create({title:'Shop private product name',media:[{assetId:photo.id}]});
 const registered=await f.signup('usage-viewer@example.test'),viewerCookie=f.cookies(registered),viewer=await registered.json(),beforeForeign=f.state();
 assert.equal((await f.call('assets?includeUsage=1',{cookie:viewerCookie})).status,404);
 assert.equal((await f.api(`shops/${f.shop.id}/assets?includeUsage=1`)).status,401);
 assert.deepEqual(f.state(),beforeForeign);
 f.db.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'viewer',?)").run(f.shop.id,viewer.user.id,new Date().toISOString());
 const beforeViewer=f.state(),assets=await f.usage({cookie:viewerCookie,headers:{'x-shop-id':viewer.shop.id}});
 assert.deepEqual(assets[0].productUsage,[projection(product)]);
 assert.deepEqual(f.state(),beforeViewer);
 f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id,viewer.user.id);
 const response=await f.call('assets?includeUsage=1',{cookie:viewerCookie});
 assert.equal(response.status,404);assert.equal((await response.text()).includes(product.title),false);
});

test('malformed cross-shop legacy associations cannot leak either tenant through usage, and revocation is rechecked within the read',async t=>{
 const f=await setup(t),ownPhoto=await f.photo(),own=await f.create({title:'Own private dress',media:[{assetId:ownPhoto.id}]}),registered=await f.signup('usage-other@example.test'),otherCookie=f.cookies(registered),other=await registered.json(),foreignPhoto=await f.photo(other.shop.id);
 const foreignResponse=await f.api(`shops/${other.shop.id}/products`,{method:'POST',cookie:otherCookie,data:{title:'Foreign private dress',media:[{assetId:foreignPhoto.id}]}}),foreign=(await foreignResponse.json()).product;
 const link=f.db.prepare('INSERT INTO v2_product_media(product_id,asset_id,position) VALUES(?,?,1)');link.run(own.id,foreignPhoto.id);link.run(foreign.id,ownPhoto.id);
 const before=f.state(),ownAssets=await f.usage(),otherAssets=(await(await f.api(`shops/${other.shop.id}/assets?includeUsage=1`,{cookie:otherCookie})).json()).assets;
 assert.deepEqual(ownAssets.map(asset=>asset.id),[ownPhoto.id]);assert.deepEqual(ownAssets[0].productUsage,[projection(own)]);
 assert.deepEqual(otherAssets.map(asset=>asset.id),[foreignPhoto.id]);assert.deepEqual(otherAssets[0].productUsage,[projection(foreign)]);
 assert.equal(JSON.stringify(ownAssets).includes(foreign.title),false);assert.equal(JSON.stringify(otherAssets).includes(own.title),false);assert.deepEqual(f.state(),before);
 const prepare=f.DB.prepare;let revoked=false;
 f.DB.prepare=sql=>{
  const statement=prepare(sql);
  if(sql.startsWith('WITH\n  member')){
   const all=statement.all;statement.all=async()=>{revoked=true;f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id,f.user.id);return all();};
  }
  return statement;
 };
 const denied=await f.call('assets?includeUsage=1');
 assert.equal(revoked,true);assert.equal(denied.status,404);assert.equal((await denied.text()).includes(own.title),false);
});

test('one usage statement cannot mix a later title or gallery removal into an earlier consistent asset read',async t=>{
 const f=await setup(t),photo=await f.photo(),product=await f.create({title:'Before the concurrent edit',media:[{assetId:photo.id}]}),prepare=f.DB.prepare;let changed=false;
 f.DB.prepare=sql=>{
  const statement=prepare(sql);
  if(sql.startsWith('WITH\n  member')){
   const all=statement.all;statement.all=async()=>{
    const snapshot=await all();
    if(!changed){
     changed=true;f.db.exec('BEGIN');
     f.db.prepare("UPDATE v2_products SET title='After the concurrent edit',version=version+1,cover_asset_id=NULL WHERE id=?").run(product.id);
     f.db.prepare('DELETE FROM v2_product_media WHERE product_id=?').run(product.id);
     f.db.prepare('UPDATE v2_shops SET draft_version=draft_version+1 WHERE id=?').run(f.shop.id);
     f.db.exec('COMMIT');
    }
    return snapshot;
   };
  }
  return statement;
 };
 const earlier=await f.usage();
 assert.equal(changed,true);assert.deepEqual(earlier[0].productUsage,[projection(product)]);
 assert.deepEqual((await f.usage())[0].productUsage,[]);
});

function seedCapacity(f,{assets=1000,products=500}={}){
 const stamp='2026-12-20T10:00:00.000Z',assetIds=[],productIds=[];
 const insertAsset=f.db.prepare("INSERT INTO v2_assets(id,shop_id,object_key,sha256,kind,mime_type,byte_size,provenance,validation_status,created_at) VALUES(?,?,?,?,?,?,100,'seller_upload','ready',?)"),insertProduct=f.db.prepare('INSERT INTO v2_products(id,shop_id,title,status,created_at,updated_at) VALUES(?,?,?,?,?,?)'),link=f.db.prepare('INSERT INTO v2_product_media(product_id,asset_id,position) VALUES(?,?,?)');
 f.db.exec('BEGIN');
 try{
  for(let index=0;index<assets;index++){
   const id=randomUUID(),digest=index.toString(16).padStart(64,'0'),video=index>=24&&index<36;
   insertAsset.run(id,f.shop.id,`v2/${f.shop.id}/assets/${digest}`,digest,video?'video':'photo',video?'video/mp4':'image/png',stamp);assetIds.push(id);
  }
  for(let index=0;index<products;index++){
   const id=randomUUID(),title=('Product '+String(index).padStart(3,'0')+' '+ 'x'.repeat(180)).slice(0,180);
   insertProduct.run(id,f.shop.id,title,index%2?'active':'draft',stamp,stamp);productIds.push(id);
   for(let position=0;position<Math.min(36,assetIds.length);position++)link.run(id,assetIds[position],position);
  }
  f.db.exec('COMMIT');
 }catch(error){f.db.exec('ROLLBACK');throw error;}
 return{assetIds,productIds};
}

test('the supported 1000-file, 500-product and 18000-link library uses one bounded usage read without repeated SQL titles',async t=>{
 const f=await setup(t),{assetIds,productIds}=seedCapacity(f),prepare=f.DB.prepare,reads=[];let usageRecords=[];
 f.DB.prepare=sql=>{
  reads.push(sql);const statement=prepare(sql);
  if(sql.startsWith('WITH\n  member')){const all=statement.all;statement.all=async()=>{const result=await all();usageRecords=result.results;return result;};}
  return statement;
 };
 const assets=await f.usage();
 assert.equal(assets.length,1000);assert.equal(reads.length,4);assert.equal(reads.filter(sql=>sql.startsWith('WITH\n  member')).length,1);
 assert.equal(usageRecords.length,19501);
 assert.equal(usageRecords.filter(record=>record.record_kind==='product').length,500);
 assert.equal(usageRecords.filter(record=>record.record_kind==='link').length,18000);
 assert.equal(usageRecords.filter(record=>record.record_kind==='link').some(record=>record.data_json.includes('Product ')),false);
 const byId=new Map(assets.map(asset=>[asset.id,asset]));
 for(const id of assetIds.slice(0,36)){assert.equal(byId.get(id).productUsage.length,500);assert.equal(new Set(byId.get(id).productUsage.map(product=>product.id)).size,500);}
 for(const id of assetIds.slice(36))assert.deepEqual(byId.get(id).productUsage,[]);
 assert.ok(byId.get(assetIds[0]).productUsage[0].title.startsWith('Product 000'));
 // The first unsupported gallery link must fail, rather than return truncated usage.
 f.db.prepare('INSERT INTO v2_product_media(product_id,asset_id,position) VALUES(?,?,36)').run(productIds[0],assetIds[36]);
 const overflow=await f.call('assets?includeUsage=1');assert.equal(overflow.status,429);assert.equal((await overflow.json()).error.code,'media_usage_limit');
});

for(const [kind,assets,products,code]of [['assets',1001,0,'media_limit'],['products',0,501,'product_limit']]){
 test(`unsupported shop ${kind} overflow fails explicitly while unqualified assets remain unchanged`,async t=>{
  const f=await setup(t);seedCapacity(f,{assets,products});
  const response=await f.call('assets?includeUsage=1');assert.equal(response.status,429);assert.equal((await response.json()).error.code,code);
  const plain=await f.call('assets');assert.equal(plain.status,200);assert.equal((await plain.json()).assets.some(asset=>Object.hasOwn(asset,'productUsage')),false);
 });
}
