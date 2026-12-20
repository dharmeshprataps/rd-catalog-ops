import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.mjs';
import {png,mp4} from './media-fixtures.mjs';
import {putAsset} from '../server/media.mjs';
import {handleCatalog,createProduct} from '../server/catalog.mjs';
import {DEFAULT_THEME} from '../server/theme.mjs';

async function context(t){const f=await fixture(t),{user,shop}=await(await f.signup()).json();const call=(tail='',method='GET',data,options={})=>handleCatalog(f.request(`/api/v2/shops/${shop.id}${tail?'/'+tail:''}`,{method,data,...options}),f.env,user,shop.id,tail);return{...f,user,shop,call};}
test('products retain ordered galleries and seller facts with optimistic versions and exact-shop ownership',async t=>{
 const f=await context(t),one=await putAsset(f.env,f.shop.id,{bytes:png(),provenance:'seller_upload'}),two=await putAsset(f.env,f.shop.id,{bytes:png({colour:80}),provenance:'seller_upload'});
 const created=await f.call('products','POST',{title:'Pink embroidered lehenga',description:'Seller description',priceOnRequest:false,priceMinor:750000,sizes:['M','L'],media:[{assetId:one.id},{assetId:two.id}],coverAssetId:two.id,reelUrls:['https://www.instagram.com/reel/ABCDE123/?utm_source=test']});assert.equal(created.status,201);const result=await created.json(),product=result.product;assert.equal(product.priceMinor,750000);assert.deepEqual(product.media.map(m=>m.id),[one.id,two.id]);assert.equal(product.coverAssetId,two.id);assert.equal(product.reelUrls[0],'https://www.instagram.com/reel/ABCDE123/');
 const updated=await f.call('products/'+product.id,'PATCH',{expectedVersion:1,title:'Seller corrected title',media:[{assetId:two.id},{assetId:one.id}],coverAssetId:one.id});const saved=(await updated.json()).product;assert.equal(saved.version,2);assert.equal(saved.title,'Seller corrected title');assert.equal(saved.priceMinor,750000);assert.deepEqual(saved.media.map(m=>m.id),[two.id,one.id]);
 await assert.rejects(f.call('products/'+product.id,'PATCH',{expectedVersion:1,title:'Stale overwrite'}),error=>error.status===409);assert.equal(f.db.prepare('SELECT title FROM v2_products WHERE id=?').get(product.id).title,'Seller corrected title');
 const other=(await(await f.signup('other@example.test')).json()),foreign=await putAsset(f.env,other.shop.id,{bytes:png(),provenance:'seller_upload'});
 await assert.rejects(f.call('products/'+product.id,'PATCH',{expectedVersion:2,media:[{assetId:foreign.id}],coverAssetId:foreign.id}),error=>error.code==='foreign_media');
 await assert.rejects(handleCatalog(f.request(`/api/v2/shops/${f.shop.id}/products`),f.env,other.user,f.shop.id,'products'),error=>error.status===404);
});
test('shop branding, WhatsApp and website settings persist in the database with strict schema boundaries',async t=>{
 const f=await context(t),logo=await putAsset(f.env,f.shop.id,{bytes:png(),provenance:'seller_upload'});
 const saved=await(await f.call('','PATCH',{expectedVersion:1,name:'Seller boutique',slug:'seller-boutique',whatsappNumber:'+91 98765 43210',instagramHandle:'@boutique',logoAssetId:logo.id,heroAssetId:logo.id})).json();assert.equal(saved.shop.whatsappNumber,'919876543210');assert.equal(saved.shop.draftVersion,2);
 const config={...structuredClone(DEFAULT_THEME),palette:'sage',layout:'minimal',font:'sans',sections:[...DEFAULT_THEME.sections].reverse()};const theme=await(await f.call('theme','PATCH',{expectedVersion:1,config})).json();assert.equal(theme.theme.version,2);assert.equal(theme.theme.config.palette,'sage');assert.equal(theme.draftVersion,3);
 assert.equal((await(await f.call('theme')).json()).theme.config.layout,'minimal');await assert.rejects(f.call('theme','PATCH',{expectedVersion:1,config}),error=>error.status===409);
 await assert.rejects(f.call('theme','PATCH',{expectedVersion:2,config:{...config,html:'<script>bad()</script>'}}),error=>error.status===400);await assert.rejects(f.call('theme','PATCH',{expectedVersion:2,config:{...config,palette:'url(https://bad.invalid)'}}),error=>error.status===400);
 await assert.rejects(f.call('','PATCH',{expectedVersion:1,name:'Stale settings'}),error=>error.status===409);
});
test('collections preserve product order and cannot include foreign products or covers',async t=>{
 const f=await context(t),one=(await createProduct(f.env,f.user,f.shop.id,{title:'One'})).product,two=(await createProduct(f.env,f.user,f.shop.id,{title:'Two'})).product;
 const response=await f.call('collections','POST',{name:'Bridal edit',slug:'bridal-edit',productIds:[two.id,one.id]});assert.equal(response.status,201);let collection=(await response.json()).collection;assert.deepEqual(collection.productIds,[two.id,one.id]);
 collection=(await(await f.call('collections/'+collection.id,'PATCH',{expectedVersion:1,productIds:[one.id,two.id],name:'Wedding edit'})).json()).collection;assert.equal(collection.version,2);assert.deepEqual(collection.productIds,[one.id,two.id]);
 const other=await(await f.signup('other@example.test')).json(),foreign=(await createProduct(f.env,other.user,other.shop.id,{title:'Private other product'})).product;
 await assert.rejects(f.call('collections/'+collection.id,'PATCH',{expectedVersion:2,productIds:[foreign.id]}),error=>error.code==='foreign_product');await assert.rejects(f.call('collections/'+collection.id,'DELETE',{expectedVersion:1}),error=>error.status===409);
 assert.equal((await f.call('collections/'+collection.id,'DELETE',{expectedVersion:2})).status,200);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM v2_collection_products').get().n,0);
});
test('stale shop fences and membership revocation cannot partially change a gallery',async t=>{
 const f=await context(t),one=await putAsset(f.env,f.shop.id,{bytes:png(),provenance:'seller_upload'}),two=await putAsset(f.env,f.shop.id,{bytes:png({colour:60}),provenance:'seller_upload'}),product=(await createProduct(f.env,f.user,f.shop.id,{title:'One',media:[{assetId:one.id}],coverAssetId:one.id})).product;
 const batch=f.env.DB.batch.bind(f.env.DB);let intercepted=false;f.env.DB.batch=async statements=>{if(!intercepted){intercepted=true;f.db.prepare("UPDATE v2_shops SET draft_version=draft_version+1,mutation_token='other-writer' WHERE id=?").run(f.shop.id);}return batch(statements);};
 await assert.rejects(f.call('products/'+product.id,'PATCH',{expectedVersion:1,title:'Stale mutation',media:[{assetId:two.id}],coverAssetId:two.id}),error=>error.status===409);
 assert.equal(f.db.prepare('SELECT title FROM v2_products WHERE id=?').get(product.id).title,'One');assert.equal(f.db.prepare('SELECT asset_id FROM v2_product_media WHERE product_id=?').get(product.id).asset_id,one.id);
 f.env.DB.batch=async statements=>{f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id,f.user.id);return batch(statements);};
 await assert.rejects(f.call('products/'+product.id,'PATCH',{expectedVersion:1,title:'Revoked mutation'}),error=>error.status===404 && error.code==='shop_not_found');assert.equal(f.db.prepare('SELECT title FROM v2_products WHERE id=?').get(product.id).title,'One');
});
test('cross-origin mutations and arbitrary media links never become catalogue data',async t=>{
 const f=await context(t);
 await assert.rejects(f.call('products','POST',{title:'Bad'},{requestOrigin:'https://evil.invalid'}),error=>error.status===403);
 for(const data of [{title:'Bad',media:[{assetId:'https://evil.invalid/private.png'}]},{title:'Bad',reelUrls:['https://evil.invalid/reel/ABC123/']},{title:'Bad',ownerId:'someone-else'},{title:'Bad',priceOnRequest:false,priceMinor:-1}])await assert.rejects(f.call('products','POST',data),error=>error.status===400);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM v2_products').get().count,0);
});

test('private shop reads and settings saves include the acting role while the storefront preview omits it',async t=>{
 const f=await context(t);
 const owner=await(await f.call()).json();
 assert.equal(owner.shop.membershipRole,'owner');
 f.db.prepare("UPDATE v2_memberships SET role='editor' WHERE shop_id=? AND account_id=?").run(f.shop.id,f.user.id);
 const saved=await(await f.call('','PATCH',{name:'Retitled catalogue',expectedVersion:owner.shop.draftVersion})).json();
 assert.equal(saved.shop.membershipRole,'editor');
 f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id,f.user.id);
 assert.equal((await(await f.call()).json()).shop.membershipRole,'viewer');
 const preview=await(await f.call('preview')).json();
 assert.equal(preview.storefront.shop.name,'Retitled catalogue');
 assert.equal(Object.hasOwn(preview.storefront.shop,'membershipRole'),false);
});
