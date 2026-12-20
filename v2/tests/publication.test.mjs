import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,origin} from './helpers.mjs';
import {png,mp4} from './media-fixtures.mjs';
import {putAsset,handleMedia} from '../server/media.mjs';
import {handleCatalog,createProduct} from '../server/catalog.mjs';
import {publishedEntry} from '../server/catalogue-entry.mjs';
import {handleStorefront} from '../server/storefront.mjs';
import {DEFAULT_THEME} from '../server/theme.mjs';
async function context(t){const f=await fixture(t),{user,shop}=await(await f.signup('owner@example.test',{slug:'test-boutique'})).json();const call=(tail='',method='GET',data)=>handleCatalog(f.request(`/api/v2/shops/${shop.id}${tail?'/'+tail:''}`,{method,data}),f.env,user,shop.id,tail);const version=()=>f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(shop.id).draft_version;await call('','PATCH',{expectedVersion:version(),whatsappNumber:'919876543210'});const photo=await putAsset(f.env,shop.id,{bytes:png(),provenance:'seller_upload'});const product=(await createProduct(f.env,user,shop.id,{title:'Bridal lehenga',status:'active',media:[{assetId:photo.id}],coverAssetId:photo.id})).product;return{...f,user,shop,photo,product,call,version,public:()=>handleStorefront(new Request(origin+'/api/v2/storefront/test-boutique'),f.env,'test-boutique')};}
test('publication is a consistent snapshot: draft product and appearance changes stay private until publishing',async t=>{
 const f=await context(t);await assert.rejects(f.public(),error=>error.status===404);
 const first=await(await f.call('publish','POST',{expectedVersion:f.version()})).json();assert.equal(first.publication.revision,1);let live=(await(await f.public()).json()).storefront;assert.equal(live.products[0].title,'Bridal lehenga');assert.equal(live.theme.palette,DEFAULT_THEME.palette);
 assert.equal((await handleMedia(new Request(origin+'/api/v2/media/'+f.photo.id),f.env,f.photo.id)).status,200);
 await f.call('products/'+f.product.id,'PATCH',{expectedVersion:1,title:'Private corrected title'});await f.call('theme','PATCH',{expectedVersion:1,config:{...structuredClone(DEFAULT_THEME),palette:'sage'}});
 live=(await(await f.public()).json()).storefront;assert.equal(live.products[0].title,'Bridal lehenga');assert.equal(live.theme.palette,DEFAULT_THEME.palette);
 const preview=(await(await f.call('preview')).json()).storefront;assert.equal(preview.products[0].title,'Private corrected title');assert.equal(preview.theme.palette,'sage');
 const second=await(await f.call('publish','POST',{expectedVersion:f.version()})).json();assert.equal(second.publication.revision,2);live=(await(await f.public()).json()).storefront;assert.equal(live.products[0].title,'Private corrected title');assert.equal(live.theme.palette,'sage');
 const restored=await(await f.call('publications/rollback','POST',{publicationId:first.publication.id,expectedVersion:f.version()})).json();assert.equal(restored.publication.revision,3);live=(await(await f.public()).json()).storefront;assert.equal(live.products[0].title,'Bridal lehenga');assert.equal(live.theme.palette,DEFAULT_THEME.palette);assert.equal((await(await f.call('preview')).json()).storefront.products[0].title,'Private corrected title');
});
test('private assets and products never leak through featured sections, collections or publication history',async t=>{
 const f=await context(t),privatePhoto=await putAsset(f.env,f.shop.id,{bytes:png({colour:40}),provenance:'seller_upload'}),privateProduct=(await createProduct(f.env,f.user,f.shop.id,{title:'Private dress',media:[{assetId:privatePhoto.id}],coverAssetId:privatePhoto.id})).product;
 await f.call('theme','PATCH',{expectedVersion:1,config:{...structuredClone(DEFAULT_THEME),featuredProductIds:[privateProduct.id,f.product.id]}});await f.call('collections','POST',{name:'Bridal',slug:'bridal',productIds:[privateProduct.id,f.product.id]});await f.call('publish','POST',{expectedVersion:f.version()});
 const live=(await(await f.public()).json()).storefront;assert.deepEqual(live.products.map(p=>p.id),[f.product.id]);assert.deepEqual(live.theme.featuredProductIds,[f.product.id]);assert.deepEqual(live.collections[0].productIds,[f.product.id]);assert.equal(JSON.stringify(live).includes('Private dress'),false);
 await assert.rejects(handleMedia(new Request(origin+'/api/v2/media/'+privatePhoto.id),f.env,privatePhoto.id),error=>error.status===404);
 await f.call('products/'+f.product.id,'PATCH',{expectedVersion:1,status:'archived'});assert.equal((await(await f.public()).json()).storefront.products.length,1,'Archiving is a draft change until publication');
 await assert.rejects(f.call('publish','POST',{expectedVersion:f.version()}),error=>error.code==='no_active_products');assert.equal((await(await f.public()).json()).storefront.products.length,1,'A failed publication retains the previous live revision');
});
test('pending video is not advertised as playable and media withdrawal is immediate',async t=>{
 const f=await context(t),movie=await putAsset(f.env,f.shop.id,{bytes:mp4(),provenance:'seller_upload'});
 await f.call('products/'+f.product.id,'PATCH',{expectedVersion:1,media:[{assetId:f.photo.id},{assetId:movie.id}],coverAssetId:f.photo.id,reelUrls:['https://www.instagram.com/reel/RealReel123/']});await f.call('publish','POST',{expectedVersion:f.version()});
 let live=(await(await f.public()).json()).storefront;assert.equal(live.products[0].media.length,1);assert.equal(live.products[0].reelUrls.length,1);await assert.rejects(handleMedia(new Request(origin+'/api/v2/media/'+movie.id),f.env,movie.id),error=>error.status===404);
 f.db.prepare("UPDATE v2_assets SET validation_status='ready' WHERE id=?").run(movie.id);await f.call('publish','POST',{expectedVersion:f.version()});live=(await(await f.public()).json()).storefront;assert.equal(live.products[0].media.length,2);assert.equal((await handleMedia(new Request(origin+'/api/v2/media/'+movie.id),f.env,movie.id)).status,200);
 f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(f.photo.id);live=(await(await f.public()).json()).storefront;assert.equal(live.products[0].coverAssetId,null);assert.equal(live.products[0].media.some(asset=>asset.id===f.photo.id),false);await assert.rejects(handleMedia(new Request(origin+'/api/v2/media/'+f.photo.id),f.env,f.photo.id),error=>error.status===404);
});
test('a racing mutation or stale publish cannot replace the current public revision',async t=>{
 const f=await context(t),published=await(await f.call('publish','POST',{expectedVersion:f.version()})).json(),stale=f.version();await f.call('products/'+f.product.id,'PATCH',{expectedVersion:1,title:'Another edit'});await assert.rejects(f.call('publish','POST',{expectedVersion:stale}),error=>error.status===409);
 const batch=f.env.DB.batch.bind(f.env.DB);f.env.DB.batch=async statements=>{f.db.prepare("UPDATE v2_shops SET draft_version=draft_version+1,mutation_token='concurrent' WHERE id=?").run(f.shop.id);return batch(statements);};await assert.rejects(f.call('publish','POST',{expectedVersion:f.version()}),error=>error.status===409);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM v2_publications').get().count,1);assert.equal(f.db.prepare('SELECT published_revision_id FROM v2_shops WHERE id=?').get(f.shop.id).published_revision_id,published.publication.id);
});
test('publishing validates shop contact, active cover, ready branding and stable public addresses',async t=>{
 const f=await context(t);await f.call('','PATCH',{expectedVersion:f.version(),whatsappNumber:''});await assert.rejects(f.call('publish','POST',{expectedVersion:f.version()}),error=>error.code==='missing_shop_details');await f.call('','PATCH',{expectedVersion:f.version(),whatsappNumber:'919876543210'});
 await f.call('products/'+f.product.id,'PATCH',{expectedVersion:1,coverAssetId:null});await assert.rejects(f.call('publish','POST',{expectedVersion:f.version()}),error=>error.code==='missing_cover');await f.call('products/'+f.product.id,'PATCH',{expectedVersion:2,coverAssetId:f.photo.id});await f.call('publish','POST',{expectedVersion:f.version()});
 await assert.rejects(f.call('','PATCH',{expectedVersion:f.version(),slug:'changed-live-address'}),error=>error.code==='published_address');assert.equal((await(await f.public()).json()).storefront.shop.slug,'test-boutique');
});

test('the main entry follows the bound publication and carries only unambiguous public garment aliases',async t=>{
 const f=await context(t), other=await(await f.signup('another@example.test')).json();
 const draft=(await createProduct(f.env,f.user,f.shop.id,{title:'Private piece'})).product;
 function addReceipt(shopId,sampleId,productId){
  f.db.prepare("INSERT INTO v2_events(id,shop_id,type,payload_json,created_at) VALUES(?,?,'retained_sample_garment',?,?)")
   .run(crypto.randomUUID(),shopId,JSON.stringify({sampleId,productId}),new Date().toISOString());
 }
 const alias='product-000000000001',shared='product-000000000002';
 addReceipt(f.shop.id,alias,f.product.id);addReceipt(other.shop.id,alias,draft.id);
 addReceipt(f.shop.id,shared,f.product.id);addReceipt(f.shop.id,shared,draft.id);
 addReceipt(f.shop.id,'product-000000000003',draft.id);
 assert.equal(await publishedEntry(f.env,f.shop.id),null);
 await f.call('publish','POST',{expectedVersion:f.version()});
 assert.equal(await publishedEntry(f.env,other.shop.id),null);
 const entry=await publishedEntry(f.env,f.shop.id);
 assert.equal(entry.headers.get('location'),'/v2/s/test-boutique');
 assert.equal(entry.headers.get('cache-control'),'no-store');assert.equal(entry.status,302);
 const snapshot=(await(await f.public()).json()).storefront;
 assert.deepEqual(snapshot.legacyProductIds,{[alias]:f.product.id});
 assert.equal(JSON.stringify(snapshot).includes(draft.id),false);
});

test('history returns only scalar metadata for the latest fifty saved snapshots',async t=>{
 const f=await context(t),stamp='2026-12-20T12:00:00.000Z';
 const insert=f.db.prepare('INSERT INTO v2_publications(id,shop_id,revision,snapshot_json,content_hash,published_by,created_at) VALUES(?,?,?,?,?,?,?)');
 for(let revision=1;revision<=51;revision++){
   const snapshot=JSON.stringify({products:Array.from({length:revision%3},()=>({description:'x'.repeat(4096)}))});
   insert.run(crypto.randomUUID(),f.shop.id,revision,snapshot,'fixture',f.user.id,stamp);
 }
 const prepare=f.DB.prepare;
 f.DB.prepare=sql=>{
   const stmt=prepare(sql),all=stmt.all;
   stmt.all=async()=>{const result=await all();assert.ok(result.results.every(row=>!Object.hasOwn(row,'snapshot_json')),'history loaded snapshot bodies');return result;};
   return stmt;
 };
 const {publications}=await(await f.call('publications')).json();
 assert.deepEqual(publications.map(p=>[p.revision,p.productCount]),Array.from({length:50},(_,i)=>[51-i,(51-i)%3]));
 assert.deepEqual(Object.keys(publications[0]).sort(),['createdAt','id','productCount','revision']);
 f.db.prepare("UPDATE v2_publications SET snapshot_json='{}' WHERE shop_id=? AND revision=51").run(f.shop.id);
 await assert.rejects(f.call('publications'),error=>error.status===503&&error.code==='invalid_publication');
});
