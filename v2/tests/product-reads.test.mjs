import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,seedCapacity} from './helpers.mjs';
import {readProducts,readProduct} from '../server/product-reads.mjs';
import {handleCatalog} from '../server/catalog.mjs';
import {putAsset} from '../server/media.mjs';
import {png,mp4} from './media-fixtures.mjs';

async function setup(t) {
  const f = await fixture(t);
  const {user,shop} = await (await f.signup()).json();
  const call = async (path,method='GET',data) => (await handleCatalog(
    f.request('/api/v2/shops/'+shop.id+'/'+path,{method,data}), f.env,user,shop.id,path
  )).json();
  const photo = colour => putAsset(f.env,shop.id,{bytes:png({colour}),provenance:'seller_upload'});
  return {...f,user,shop,call,photo};
}

test('private product detail hydrates only the requested dress and its gallery',async t=>{
  const f=await setup(t), photo=await f.photo(80);
  let target;
  for(let n=0;n<12;n++){
    const {product}=await f.call('products','POST',{title:'Dress '+n,media:[{assetId:photo.id,altText:'Detail '+n}]});
    target=product;
  }
  const list=await f.call('products'), rows=[];
  const prepare=f.DB.prepare;
  f.DB.prepare=sql=>{
    const stmt=prepare(sql), original=stmt.all;
    stmt.all=async()=>{const result=await original(); rows.push(result.results.length); return result;};
    return stmt;
  };
  assert.equal(await readProduct(f.env,f.shop.id,null),null);
  const detail=await f.call('products/'+target.id);
  assert.deepEqual(detail.product,list.products.find(p=>p.id===target.id));
  assert.ok(rows.every(count=>count<=1),'detail read materialized unrelated rows: '+rows);
  const other=await (await f.signup('another@example.test')).json();
  await assert.rejects(handleCatalog(f.request('shops/'+other.shop.id+'/products/'+target.id),f.env,other.user,other.shop.id,'products/'+target.id),e=>e.status===404);
});

test('implicit product cover follows seller gallery order after videos and ignores pending photos',async t=>{
  const f=await setup(t), photos=[await f.photo(40),await f.photo(80),await f.photo(120)];
  const dbOrder=f.db.prepare("SELECT id FROM v2_assets WHERE shop_id=? AND validation_status IN ('ready','pending') AND id IN(SELECT value FROM json_each(?))").all(f.shop.id,JSON.stringify(photos.map(a=>a.id))).map(r=>r.id);
  const video=await putAsset(f.env,f.shop.id,{bytes:mp4(),provenance:'seller_upload'});
  const [first,second,third]=dbOrder;
  const create=async ids=>(await f.call('products','POST',{title:'Dress',media:ids.map(assetId=>({assetId}))})).product;
  const created=await create([video.id,third,second,first]);
  assert.equal(created.coverAssetId,third);
  assert.deepEqual(created.media.map(a=>a.id),[video.id,third,second,first]);
  f.db.prepare("UPDATE v2_assets SET validation_status='pending' WHERE id=?").run(third);
  assert.equal((await create([third,second,first])).coverAssetId,second);
  const cleared=await f.call('products/'+created.id,'PATCH',{expectedVersion:1,coverAssetId:null});
  assert.equal(cleared.product.coverAssetId,null);
});

test('cover withdrawn during product save leaves the draft version and existing product intact',async t=>{
  const f=await setup(t),one=await f.photo(65),two=await f.photo(95);
  const {product,draftVersion}=await f.call('products','POST',{title:'Original title',media:[{assetId:one.id},{assetId:two.id}],coverAssetId:one.id});
  const batch=f.DB.batch;
  f.DB.batch=statements=>{f.db.prepare("UPDATE v2_assets SET validation_status='pending' WHERE id=?").run(two.id);return batch(statements);};
  await assert.rejects(f.call('products/'+product.id,'PATCH',{expectedVersion:1,title:'Racing edit',coverAssetId:two.id}),e=>e.status===409);
  const current=(await f.call('products/'+product.id)).product;
  assert.equal(current.title,'Original title');assert.equal(current.coverAssetId,one.id);
  assert.equal(current.version,1);assert.equal(f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(f.shop.id).draft_version,draftVersion);
});

test('a 500-dress catalogue returns only the target gallery or the active ready subset',async t=>{
  const f=await setup(t),{assetIds,productIds}=seedCapacity(f);
  f.db.prepare("UPDATE v2_assets SET validation_status='pending' WHERE id=?").run(assetIds[35]);
  const original=f.DB.prepare,counts=[];
  f.DB.prepare=sql=>{
    const stmt=original(sql),all=stmt.all;
    stmt.all=async()=>{const result=await all();counts.push(result.results.length);return result;};
    return stmt;
  };
  const target=await readProduct(f.env,f.shop.id,productIds[1]);
  assert.deepEqual(counts,[1,36]);
  assert.deepEqual(target.media.map(a=>a.id),assetIds.slice(0,36));
  counts.length=0;
  const published=await readProducts(f.env,f.shop.id,{published:true});
  assert.deepEqual(counts,[250,250*35]);
  assert.equal(published.length,250);
  assert.ok(published.every(p=>p.status==='active'&&p.media.length===35&&p.media.every(a=>a.validationStatus==='ready')));
});
