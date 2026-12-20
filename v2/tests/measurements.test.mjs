import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,secret} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {png} from './media-fixtures.mjs';
import {defaultMeasurements,measurementData,measurementsView,MEASUREMENT_LIMITS} from '../server/measurements.mjs';

const confirmed=(extra={})=>({...defaultMeasurements(),status:'confirmed',values:{...defaultMeasurements().values,bust:36.25,waist:30,skirtLength:42},notes:'Seller measured this garment.',notesSource:'seller',...extra});
async function setup(t){
 const f=await fixture(t);f.setTime(Date.now());const signed=await f.signup(),cookie=f.cookies(signed),{user,shop}=await signed.json();
 const api=(path,options={})=>handleV2(f.request(path,options),f.env),call=(tail='',options={})=>api(`shops/${shop.id}${tail?'/'+tail:''}`,{cookie,...options});
 const create=async(data={})=>{const r=await call('products',{method:'POST',data:{title:'Seller garment',...data}});assert.equal(r.status,201,await r.clone().text());return(await r.json()).product;};
 const get=async id=>(await(await call('products/'+id)).json()).product;
 const patch=async(p,data)=>{const r=await call('products/'+p.id,{method:'PATCH',data:{expectedVersion:p.version,...data}});assert.equal(r.status,200,await r.clone().text());return(await r.json()).product;};
 const version=()=>f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(shop.id).draft_version;
 const publish=async()=>{const r=await call('publish',{method:'POST',data:{expectedVersion:version()}});assert.equal(r.status,200,await r.clone().text());return(await r.json()).publication;};
 const live=async()=>{const r=await api('storefront/'+shop.slug);assert.equal(r.status,200,await r.clone().text());return(await r.json()).storefront;};
 const source=async(colour=180)=>{const id=randomUUID(),externalId='Source'+randomUUID().replaceAll('-','').slice(0,12),stamp=new Date().toISOString(),url=`https://www.instagram.com/reel/${externalId}/`;f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,caption,status,metadata_json,version,created_at,updated_at) VALUES(?,?,'instagram',?,?,'Source description','captured',?,1,?,?)").run(id,shop.id,externalId,url,JSON.stringify({sourceVerification:'post-permalink-article'}),stamp,stamp);const asset=await putAsset(f.env,shop.id,{bytes:png({colour}),provenance:'instagram_original',sourcePostId:id});f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,0)').run(id,asset.id);return{id,asset,externalId,url};};
 return{...f,user,shop,cookie,api,call,create,get,patch,version,publish,live,source};
}

test('measurement schema keeps unknowns explicit and validates units, provenance labels and numeric bounds without coercion',()=>{
 const defaults=defaultMeasurements();assert.deepEqual(measurementData({}),defaults);defaults.values.bust=20;assert.equal(defaultMeasurements().values.bust,null);
 assert.equal(measurementData(confirmed()).values.bust,36.25);assert.equal(measurementData(confirmed({notesSource:'inferred'})).values.bust,36.25,'note source is independent of seller measurement confirmation');
 for(const unit of ['in','cm'])for(const [field,max]of Object.entries(MEASUREMENT_LIMITS[unit])){
  assert.equal(measurementData({unit,values:{[field]:max}}).values[field],max);
  for(const bad of [0,-1,0.01,max+0.1,NaN,Infinity,-Infinity,'36',true,{},[]])assert.throws(()=>measurementData({unit,values:{[field]:bad}}),error=>error.status===400,`${unit}/${field}/${String(bad)}`);
 }
 for(const data of [null,[],{unit:'mm'},{unit:null},{status:'measured'},{status:null},{notesSource:'ai'},{notesSource:null},{values:null},{values:{height:20}},{values:{bust:20,aiConfidence:.9}},{inferredValues:{bust:34}},{values:{bust:20},provider:'vision'},{notes:'x'.repeat(1001)},{notes:12},{notes:'bad\u0000note'}])assert.throws(()=>measurementData(data),error=>error.status===400);
 assert.equal(measurementData({notes:'  Fit must be checked by the seller.  ',notesSource:'inferred'}).notes,'Fit must be checked by the seller.');assert.deepEqual(measurementsView(null),defaultMeasurements());
 assert.throws(()=>measurementsView('{bad'),error=>error.status===503);assert.throws(()=>measurementsView('{"values":{"bust":"36"}}'),error=>error.status===503);
});

test('seller measurement edits persist with their product version and omission preserves every saved value',async t=>{
 const f=await setup(t);let p=await f.create();assert.deepEqual(p.measurements,defaultMeasurements());
 p=await f.patch(p,{measurements:confirmed()});assert.equal(p.version,2);assert.deepEqual((await f.get(p.id)).measurements,confirmed());
 const stored=f.db.prepare('SELECT * FROM v2_product_measurements WHERE product_id=?').get(p.id);p=await f.patch(p,{title:'Seller title changed',sizes:['M']});assert.deepEqual(p.measurements,confirmed());assert.deepEqual(f.db.prepare('SELECT * FROM v2_product_measurements WHERE product_id=?').get(p.id),stored);
 p=await f.patch(p,{measurements:{unit:'cm',status:'estimated',values:{bust:92.1},notes:'Seller estimate; confirm before ordering.',notesSource:'seller'}});assert.equal(p.measurements.values.bust,92.1);assert.equal(p.measurements.unit,'cm');assert.equal(p.measurements.status,'estimated');assert.equal(p.measurements.values.waist,null);
 p=await f.patch(p,{measurements:defaultMeasurements()});assert.deepEqual(p.measurements,defaultMeasurements());
});

test('invalid measurement changes and unsupported inference fields cannot partially change a product',async t=>{
 const f=await setup(t),p=await f.create({measurements:confirmed()}),before=f.version();
 for(const measurements of [null,{unit:'feet'},{status:'confirmed',values:{bust:'34'}},{values:{bust:0}},{values:{hips:500}},{values:{bust:32},confidence:1}]){
  const r=await f.call('products/'+p.id,{method:'PATCH',data:{expectedVersion:p.version,title:'Must not save',measurements}});assert.equal(r.status,400);assert.equal((await f.get(p.id)).title,p.title);assert.deepEqual((await f.get(p.id)).measurements,p.measurements);assert.equal(f.version(),before);
 }
 const malformed=await f.call('products/'+p.id,{method:'PATCH',headers:{'content-type':'application/json'},body:`{"expectedVersion":${p.version},"measurements":{"values":{"bust":1e309}}}`});assert.equal(malformed.status,400);
 const count=f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n;assert.equal((await f.call('products',{method:'POST',data:{title:'Invalid new product',measurements:{values:{bust:false}}}})).status,400);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,count);
});

test('measurement reads and writes require the exact product/shop membership and reject read-only mutation',async t=>{
 const f=await setup(t),p=await f.create({measurements:confirmed()}),otherResponse=await f.signup('other-measurements@example.test'),otherCookie=f.cookies(otherResponse),other=await otherResponse.json();
 const foreign=await f.api(`shops/${other.shop.id}/products`,{cookie:otherCookie,method:'POST',data:{title:'Other private garment',measurements:confirmed({notes:'Private other seller'})}});assert.equal(foreign.status,201);const otherProduct=(await foreign.json()).product;
 for(const method of ['GET','PATCH']){const r=await f.call('products/'+p.id,{cookie:otherCookie,method,...(method==='PATCH'?{data:{expectedVersion:p.version,measurements:defaultMeasurements()}}:{})});assert.equal(r.status,404);}
 assert.equal((await f.call('products/'+otherProduct.id,{method:'PATCH',data:{expectedVersion:1,measurements:confirmed()}})).status,404);assert.equal((await f.api(`shops/${f.shop.id}/products/${p.id}`)).status,401);
 f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id,f.user.id);assert.equal((await f.call('products/'+p.id,{method:'PATCH',data:{expectedVersion:p.version,measurements:defaultMeasurements()}})).status,403);assert.deepEqual((await f.get(p.id)).measurements,confirmed());
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_product_measurements').get().n,2);
});

test('stale versions, racing shop mutations and revoked membership cannot detach measurement writes from product edits',async t=>{
 const f=await setup(t),p=await f.create({measurements:confirmed()}),before=f.db.prepare('SELECT * FROM v2_product_measurements WHERE product_id=?').get(p.id);
 const saved=await f.patch(p,{title:'Current seller title',measurements:confirmed({notes:'Current seller facts'})});assert.equal((await f.call('products/'+p.id,{method:'PATCH',data:{expectedVersion:p.version,measurements:defaultMeasurements()}})).status,409);
 const batch=f.env.DB.batch;let once=false;f.env.DB.batch=async statements=>{if(!once){once=true;f.db.prepare("UPDATE v2_shops SET draft_version=draft_version+1,mutation_token='other-writer' WHERE id=?").run(f.shop.id);}return batch(statements);};
 assert.equal((await f.call('products/'+p.id,{method:'PATCH',data:{expectedVersion:saved.version,title:'Stale title',measurements:defaultMeasurements()}})).status,409);assert.equal((await f.get(p.id)).title,'Current seller title');assert.equal((await f.get(p.id)).measurements.notes,'Current seller facts');
 f.env.DB.batch=async statements=>{f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id,f.user.id);return batch(statements);};
 assert.equal((await f.call('products/'+p.id,{method:'PATCH',data:{expectedVersion:saved.version,measurements:defaultMeasurements()}})).status,404);const after=f.db.prepare('SELECT * FROM v2_product_measurements WHERE product_id=?').get(p.id);assert.notEqual(after.data_json,before.data_json);assert.equal(JSON.parse(after.data_json).notes,'Current seller facts');
});

test('concurrent measurement edits have one complete winner and failed creation rolls back its sidecar',async t=>{
 const f=await setup(t),p=await f.create(),choices=[['One',31],['Two',33]];
 const results=await Promise.all(choices.map(([title,waist])=>f.call('products/'+p.id,{method:'PATCH',data:{expectedVersion:p.version,title,measurements:confirmed({values:{...defaultMeasurements().values,waist}})}})));assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
 const saved=await f.get(p.id);assert.equal(saved.version,2);assert.equal(saved.measurements.values.waist,new Map(choices).get(saved.title));
 const batch=f.env.DB.batch,version=f.version();f.env.DB.batch=statements=>batch([...statements,{sync(){throw Error('Simulated sidecar transaction failure');}}]);
 assert.equal((await f.call('products',{method:'POST',data:{title:'Must roll back',measurements:confirmed()}})).status,503);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_product_measurements').get().n,1);assert.equal(f.version(),version);
});

test('saved measurements publish only with the chosen revision; older publications and rollback never borrow private numbers',async t=>{
 const f=await setup(t),asset=await putAsset(f.env,f.shop.id,{bytes:png()}),a=confirmed(),b=confirmed({status:'estimated',values:{...defaultMeasurements().values,bust:38},notes:'Private draft fit notes'});let p=await f.create({status:'active',measurements:a,media:[{assetId:asset.id}],coverAssetId:asset.id});
 await f.call('',{method:'PATCH',data:{expectedVersion:f.version(),whatsappNumber:'15555550123'}});const first=await f.publish();assert.deepEqual((await f.live()).products[0].measurements,a);
 p=await f.patch(p,{measurements:b});assert.deepEqual((await f.live()).products[0].measurements,a);assert.deepEqual((await(await f.call('preview')).json()).storefront.products[0].measurements,b);
 await f.publish();assert.deepEqual((await f.live()).products[0].measurements,b);assert.equal((await f.call('publications/rollback',{method:'POST',data:{expectedVersion:f.version(),publicationId:first.id}})).status,200);assert.deepEqual((await f.live()).products[0].measurements,a);assert.deepEqual((await f.get(p.id)).measurements,b);
 const current=f.db.prepare('SELECT published_revision_id FROM v2_shops WHERE id=?').get(f.shop.id).published_revision_id,old=f.db.prepare('SELECT snapshot_json FROM v2_publications WHERE id=?').get(current),legacy=JSON.parse(old.snapshot_json);delete legacy.products[0].measurements;f.db.prepare('UPDATE v2_publications SET snapshot_json=? WHERE id=?').run(JSON.stringify(legacy),current);
 const savedLegacy=f.db.prepare('SELECT snapshot_json FROM v2_publications WHERE id=?').get(current).snapshot_json;assert.deepEqual((await f.live()).products[0].measurements,defaultMeasurements());assert.equal(JSON.stringify(await f.live()).includes('Private draft fit notes'),false);assert.equal(f.db.prepare('SELECT snapshot_json FROM v2_publications WHERE id=?').get(current).snapshot_json,savedLegacy);
 assert.equal((await f.call('publications/rollback',{method:'POST',data:{expectedVersion:f.version(),publicationId:current}})).status,200);assert.deepEqual((await f.live()).products[0].measurements,defaultMeasurements());assert.deepEqual((await f.get(p.id)).measurements,b);
});

test('source-created and legacy products default to unknown measurements, and source attachment/re-import preserves seller measurements',async t=>{
 const f=await setup(t),first=await f.source(),created=await f.call(`sources/${first.id}/product`,{method:'POST',data:{}});assert.equal(created.status,200);const generated=(await created.json()).product;assert.deepEqual(generated.measurements,defaultMeasurements());assert.equal(f.db.prepare('SELECT * FROM v2_product_measurements WHERE product_id=?').get(generated.id),undefined);
 const p=await f.create({measurements:confirmed()}),next=await f.source(120),attached=await f.call(`sources/${next.id}/attach`,{method:'POST',data:{productId:p.id,expectedVersion:p.version}});assert.equal(attached.status,200,await attached.clone().text());let saved=(await attached.json()).product;assert.deepEqual(saved.measurements,confirmed());
 const operator=(path,data)=>f.api('operator/'+path,{method:'POST',headers:{authorization:'Bearer '+secret},data});await f.call('imports',{method:'POST',data:{profileUrl:'https://www.instagram.com/sample_boutique/',limit:3,requestId:randomUUID()}});const job=(await(await operator('jobs/claim',{kinds:['instagram_import']})).json()).job;
 const recaptured=await operator(`jobs/${job.id}/source`,{leaseToken:job.leaseToken,externalId:next.externalId,url:next.url,caption:'Updated capture description',metadata:{sourceVerification:'post-permalink-article'},assetIds:[next.asset.id]});assert.equal(recaptured.status,200);const reused=await f.call(`sources/${next.id}/product`,{method:'POST',data:{title:'Do not replace seller facts'}});assert.equal(reused.status,200);saved=(await reused.json()).product;assert.equal(saved.id,p.id);assert.deepEqual(saved.measurements,confirmed());
 const standalone=await f.create({title:'Legacy factory-compatible'});f.db.prepare('DELETE FROM v2_product_measurements WHERE product_id=?').run(standalone.id);assert.deepEqual((await f.get(standalone.id)).measurements,defaultMeasurements());
});

test('measurement sidecars enforce parent identity and cascade when an otherwise unreferenced product is removed',async t=>{
 const f=await setup(t),p=await f.create({measurements:confirmed()});assert.throws(()=>f.db.prepare('INSERT INTO v2_product_measurements(product_id,data_json,updated_at) VALUES(?,?,?)').run(randomUUID(),'{}',new Date().toISOString()),/FOREIGN KEY/i);f.db.prepare('DELETE FROM v2_products WHERE id=?').run(p.id);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_product_measurements').get().n,0);
});
