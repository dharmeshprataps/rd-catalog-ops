import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,secret} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {sourceMetadata} from '../server/source-links.mjs';
import {png,mp4} from './media-fixtures.mjs';

async function setup(t){
 const f=await fixture(t);f.setTime(Date.now());
 const registered=await f.signup(),cookie=f.cookies(registered),identity=await registered.json(),shopId=identity.shop.id;
 const api=(path,options={})=>handleV2(f.request(path,options),f.env);
 const call=(path,options={})=>api(`shops/${shopId}/${path}`,{cookie,...options});
 const post=(path,data,options={})=>call(path,{method:'POST',data,...options});
 let serial=0;
 const source=({metadata={},status='captured'}={})=>{
  const id=randomUUID(),externalId='SyntheticPhoto'+serial++,stamp=new Date().toISOString(),url=`https://www.instagram.com/reel/${externalId}/`;
  f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,caption,status,metadata_json,version,created_at,updated_at) VALUES(?,?,'instagram',?,?,'Saved original caption',?,?,1,?,?)")
   .run(id,shopId,externalId,url,status,JSON.stringify({sourceVerification:'post-permalink-article',...metadata}),stamp,stamp);
  return{id,externalId,url};
 };
 const row=id=>f.db.prepare('SELECT * FROM v2_sources WHERE id=?').get(id);
 const photo=(colour=100,options={})=>putAsset(f.env,shopId,{bytes:png({colour}),...options});
 const supply=(s,asset,version=row(s.id).version,options={})=>post(`sources/${s.id}/photo`,{assetId:asset.id,expectedSourceVersion:version,confirmed:true},options);
 const draftVersion=()=>f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(shopId).draft_version;
 const tables=()=>Object.fromEntries(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all().map(({name})=>[name,f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
 const view=async s=>(await(await call('sources?limit=25')).json()).sources.find(item=>item.id===s.id);
 const operator=(path,data)=>api('operator/'+path,{method:'POST',headers:{authorization:'Bearer '+secret},data});
 const claim=async()=>{
  assert.equal((await post('imports',{profileUrl:'https://www.instagram.com/synthetic_photo_shop/',limit:10,requestId:randomUUID()})).status,201);
  return(await(await operator('jobs/claim',{kinds:['instagram_import']})).json()).job;
 };
 const captured=(job,s,assetIds=[])=>operator(`jobs/${job.id}/source`,{leaseToken:job.leaseToken,externalId:s.externalId,url:s.url,caption:'New capture caption',metadata:{sourceVerification:'post-permalink-article'},assetIds});
 return{...f,...identity,cookie,shopId,api,call,post,source,row,photo,supply,draftVersion,tables,view,operator,claim,captured};
}
const counts=f=>Object.fromEntries(['v2_products','v2_product_media','v2_product_measurements','v2_publications','v2_publication_assets','v2_jobs','v2_captures','v2_job_stages'].map(name=>[name,f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));

test('explicit seller supplementation records association provenance atomically and leaves original bytes/capture fields untouched',async t=>{
 const f=await setup(t),s=f.source({metadata:{sellerNote:'Keep this',productLinksExplicit:true,productIds:[],lastProductCorrection:{kept:true}},status:'unavailable'}),asset=await f.photo();
 const original=f.row(s.id),assetRow=f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(asset.id),unchanged=counts(f),draft=f.draftVersion();
 const response=await f.supply(s,asset),body=await response.json();
 assert.equal(response.status,200,JSON.stringify(body));assert.equal(body.reused,false);
 assert.equal(body.source.id,s.id);assert.equal(body.source.version,2);assert.equal(body.source.url,s.url);assert.equal(body.source.status,'unavailable');
 assert.equal(body.source.photos[0].id,asset.id);assert.equal(body.source.photos[0].provenance,'seller_upload');assert.equal(body.source.photos[0].sourceSelection,'seller_selected');
 assert.deepEqual(body.source.suppliedPhoto,{assetId:asset.id,provenance:'seller_selected',selectedAt:sourceMetadata(f.row(s.id)).sellerPhotoAssignment.selectedAt});
 assert.equal(JSON.stringify(body).includes(f.user.id),false);
 const stored=f.row(s.id),metadata=sourceMetadata(stored);
 assert.equal(metadata.sellerNote,'Keep this');assert.deepEqual(metadata.lastProductCorrection,{kept:true});assert.equal(metadata.productLinksExplicit,true);assert.deepEqual(metadata.productIds,[]);
 assert.deepEqual(metadata.sellerSelectedPhotoIds,[asset.id]);assert.equal(metadata.sellerPhotoAssignment.selectedBy,f.user.id);assert.equal(metadata.sellerPhotoAssignment.expectedSourceVersion,1);assert.equal(metadata.sellerPhotoAssignment.resultVersion,2);
 for(const key of ['canonical_url','caption','status','created_at','provider','external_id'])assert.equal(stored[key],original[key]);
 assert.deepEqual(f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(asset.id),assetRow);assert.deepEqual(counts(f),unchanged);assert.equal(f.objects.size,1);assert.equal(f.draftVersion(),draft+1);
 assert.equal(f.db.prepare('SELECT position FROM v2_source_assets WHERE source_id=?').get(s.id).position,0);
 assert.deepEqual(await f.view(s),body.source);
 const legacy=await(await f.call('sources')).json();assert.deepEqual(legacy.sources[0],body.source);assert.deepEqual(legacy.summary,{captured:1,usable:1,photos:1,videos:0});
 assert.equal((await f.api('media/'+asset.id)).status,404);
});

test('video-only and already-linked posts gain a photo without changing products, covers, galleries or a published snapshot',async t=>{
 const f=await setup(t),cover=await f.photo(101),created=await f.post('products',{title:'Published seller dress',description:'Exact seller facts',status:'active',media:[{assetId:cover.id,altText:'Saved gallery description'}],coverAssetId:cover.id});
 assert.equal(created.status,201);const product=(await created.json()).product;
 f.db.prepare("UPDATE v2_shops SET whatsapp_number='15555550123' WHERE id=?").run(f.shopId);
 const published=await f.post('publish',{expectedVersion:f.draftVersion()});assert.equal(published.status,200,await published.clone().text());
 const publicBefore=await(await f.api('storefront/'+f.shop.slug)).json();
 const s=f.source({metadata:{productIds:[product.id],productLinksExplicit:true}}),video=await putAsset(f.env,f.shopId,{bytes:mp4(),provenance:'instagram_original',sourcePostId:s.id});
 f.db.prepare("UPDATE v2_assets SET validation_status='ready' WHERE id=?").run(video.id);
 f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,4)').run(s.id,video.id);
 const clean=await f.photo(102),before=counts(f),videoRow=f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(video.id),response=await f.supply(s,clean),body=await response.json();
 assert.equal(response.status,200,JSON.stringify(body));assert.deepEqual(body.source.productIds,[product.id]);assert.equal(body.source.videos[0].id,video.id);
 assert.equal(f.db.prepare('SELECT position FROM v2_source_assets WHERE source_id=? AND asset_id=?').get(s.id,clean.id).position,5);
 assert.deepEqual(counts(f),before);assert.deepEqual(f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(video.id),videoRow);
 assert.deepEqual(await(await f.api('storefront/'+f.shop.slug)).json(),publicBefore);assert.equal((await f.api('media/'+clean.id)).status,404);
 const opened=await f.post(`sources/${s.id}/product`,{title:'Do not replace existing dress',expectedSourceVersion:2});assert.equal(opened.status,200);assert.equal((await opened.json()).product.id,product.id);assert.deepEqual(counts(f),before);
});

test('legacy maximum-position sentinel is preserved and a later product creation deliberately uses the supplied photo',async t=>{
 const f=await setup(t),s=f.source(),video=await putAsset(f.env,f.shopId,{bytes:mp4(),provenance:'instagram_original',sourcePostId:s.id}),photo=await f.photo(103);
 f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,?)').run(s.id,video.id,Number.MAX_SAFE_INTEGER);
 assert.equal((await f.supply(s,photo)).status,200);
 assert.equal(f.db.prepare('SELECT position FROM v2_source_assets WHERE source_id=? AND asset_id=?').get(s.id,photo.id).position,Number.MAX_SAFE_INTEGER);
 assert.equal(f.db.prepare('SELECT position FROM v2_source_assets WHERE source_id=? AND asset_id=?').get(s.id,video.id).position,Number.MAX_SAFE_INTEGER);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,0);
 const created=await f.post(`sources/${s.id}/product`,{title:'Explicit new draft',expectedSourceVersion:2});assert.equal(created.status,200,await created.clone().text());
 const product=(await created.json()).product;assert.equal(product.coverAssetId,photo.id);assert.equal(product.status,'draft');assert.equal(product.media.length,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
});

test('lost acknowledgements and duplicate concurrent saves mutate once; competing and stale photo choices never replace the winner',async t=>{
 const f=await setup(t),s=f.source(),a=await f.photo(104),b=await f.photo(105),draft=f.draftVersion();
 const attempts=await Promise.all([f.supply(s,a,1),f.supply(s,a,1)]);
 assert.deepEqual(attempts.map(response=>response.status),[200,200]);assert.deepEqual((await Promise.all(attempts.map(response=>response.json()))).map(body=>body.reused).sort(),[false,true]);
 assert.equal(f.row(s.id).version,2);assert.equal(f.draftVersion(),draft+1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_source_assets WHERE source_id=?').get(s.id).n,1);
 const before=f.tables();assert.equal((await(await f.supply(s,a,1)).json()).reused,true);assert.deepEqual(f.tables(),before);
 for(const [asset,version]of [[b,1],[b,2],[a,2]]){assert.equal((await f.supply(s,asset,version)).status,409);assert.deepEqual(f.tables(),before);}
 f.db.prepare('UPDATE v2_sources SET version=version+1 WHERE id=?').run(s.id);
 assert.equal((await(await f.supply(s,a,1)).json()).reused,true,'later link corrections do not invalidate a still-valid exact receipt');
 const next=f.source(),results=await Promise.all([f.supply(next,a,1),f.supply(next,b,1)]);
 assert.deepEqual(results.map(response=>response.status).sort(),[200,409]);assert.equal(f.row(next.id).version,2);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_source_assets WHERE source_id=?').get(next.id).n,1);
});

test('strict confirmation, ready photo provenance and exact shop membership are required without writes',async t=>{
 const f=await setup(t),s=f.source(),a=await f.photo(106),base={assetId:a.id,expectedSourceVersion:1,confirmed:true};
 const otherResponse=await f.signup('foreign-photo@example.test'),other=await otherResponse.json(),otherCookie=f.cookies(otherResponse),foreign=await putAsset(f.env,other.shop.id,{bytes:png({colour:107})});
 for(const data of [{...base,confirmed:false},{...base,confirmed:undefined},{...base,confirmed:'true'},{...base,extra:true},{...base,assetId:'bad'},{...base,expectedSourceVersion:0},{...base,expectedSourceVersion:'1'},{...base,expectedSourceVersion:undefined}]){
  const before=f.tables();assert.equal((await f.post(`sources/${s.id}/photo`,data)).status,400);assert.deepEqual(f.tables(),before);
 }
 for(const asset of [foreign,{id:randomUUID()}]){const before=f.tables();assert.equal((await f.supply(s,asset)).status,404);assert.deepEqual(f.tables(),before);}
 assert.equal((await f.supply(s,a,1,{cookie:otherCookie})).status,404);assert.equal((await f.supply(s,a,1,{cookie:''})).status,401);
 for(const [kind,status,provenance]of [['photo','rejected','seller_upload'],['photo','pending','seller_upload'],['photo','uploading','seller_upload'],['video','ready','seller_upload'],['photo','ready','browser_screenshot']]){
  f.db.prepare('UPDATE v2_assets SET kind=?,validation_status=?,provenance=? WHERE id=?').run(kind,status,provenance,a.id);
  const before=f.tables();assert.equal((await f.supply(s,a)).status,400);assert.deepEqual(f.tables(),before);
 }
 f.db.prepare("UPDATE v2_assets SET kind='photo',validation_status='ready',provenance='seller_upload' WHERE id=?").run(a.id);
 f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);
 const readOnly=f.tables();assert.equal((await f.supply(s,a)).status,403);assert.deepEqual(f.tables(),readOnly);assert.equal((await f.call('sources?limit=25')).status,200);
 f.db.prepare("UPDATE v2_memberships SET role='editor' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);assert.equal((await f.supply(s,a)).status,200);
 f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shopId,f.user.id);const revoked=f.tables();assert.equal((await f.supply(s,a,1)).status,404);assert.deepEqual(f.tables(),revoked);
});

for(const change of ['revoke','demote','source','shop','asset','photo'])test(`a racing ${change} change fences the entire photo receipt and edge`,async t=>{
 const f=await setup(t),s=f.source(),a=await f.photo(108),competitor=await f.photo(109),original=f.row(s.id),draft=f.draftVersion(),batch=f.DB.batch;
 let changed=false;
 f.DB.batch=async statements=>{
  if(!changed&&statements[0]?.sql.startsWith('UPDATE v2_shops SET draft_version')){
   changed=true;
   if(change==='revoke')f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shopId,f.user.id);
   if(change==='demote')f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);
   if(change==='source')f.db.prepare('UPDATE v2_sources SET version=version+1 WHERE id=?').run(s.id);
   if(change==='shop')f.db.prepare('UPDATE v2_shops SET draft_version=draft_version+1 WHERE id=?').run(f.shopId);
   if(change==='asset')f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(a.id);
   if(change==='photo')f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,0)').run(s.id,competitor.id);
  }
  return batch(statements);
 };
 const response=await f.supply(s,a);assert.equal(changed,true);assert.equal(response.status,change==='revoke'?404:change==='demote'?403:409,await response.clone().text());
 assert.equal(f.row(s.id).metadata_json,original.metadata_json);assert.equal(f.row(s.id).version,1+(change==='source'?1:0));assert.equal(f.draftVersion(),draft+(change==='shop'?1:0));
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_source_assets WHERE source_id=? AND asset_id=?').get(s.id,a.id).n,0);
});

test('a partial batch failure rolls back shop version, association and seller receipt together',async t=>{
 const f=await setup(t),s=f.source(),a=await f.photo(110),before=f.tables(),batch=f.DB.batch;
 f.DB.batch=async statements=>{
  if(statements[0]?.sql.startsWith('UPDATE v2_shops SET draft_version'))statements.splice(2,0,{sync(){throw Error('Synthetic interrupted transaction');}});
  return batch(statements);
 };
 const response=await f.supply(s,a);assert.equal(response.status,503);assert.deepEqual(f.tables(),before);
 f.DB.batch=batch;assert.equal((await f.supply(s,a)).status,200);
});

test('rejected photos stay rejected on same-byte reupload, prior photo selection remains recorded and original-ready posts cannot be supplemented',async t=>{
 const f=await setup(t),s=f.source(),a=await f.photo(111),b=await f.photo(112);
 assert.equal((await f.supply(s,a)).status,200);f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(a.id);
 const duplicate=await f.photo(111);assert.equal(duplicate.id,a.id);assert.equal(duplicate.validationStatus,'rejected');
 const rejected=f.tables();assert.equal((await f.supply(s,duplicate,1)).status,400);assert.deepEqual(f.tables(),rejected);
 assert.equal((await f.supply(s,b)).status,200);assert.deepEqual(sourceMetadata(f.row(s.id)).sellerSelectedPhotoIds,[a.id,b.id]);assert.equal(f.row(s.id).version,3);assert.equal((await f.view(s)).photos.length,1);
 const original=f.source(),asset=await f.photo(113,{provenance:'instagram_original',sourcePostId:original.id});f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,0)').run(original.id,asset.id);
 const before=f.tables(),response=await f.supply(original,b);assert.equal(response.status,409);assert.equal((await response.json()).error.code,'source_photo_exists');assert.deepEqual(f.tables(),before);
});

for(const origin of ['seller_upload','instagram_original'])test(`seller selection is not worker capture evidence; genuine same-byte ${origin} attestation still works`,async t=>{
 const f=await setup(t),s=f.source(),other=f.source(),bytes=png({colour:origin==='seller_upload'?114:115}),asset=await putAsset(f.env,f.shopId,{bytes,provenance:origin,...origin==='instagram_original'?{sourcePostId:other.id}:{}});
 const originalAsset=f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(asset.id),job=await f.claim();
 assert.equal((await f.captured(job,s)).status,200);assert.equal((await f.supply(s,asset)).status,200);
 const originalSource=f.row(s.id),before=f.tables(),spoof=await f.captured(job,s,[asset.id]);assert.equal(spoof.status,400);assert.equal((await spoof.json()).error.code,'invalid_source_assets');assert.deepEqual(f.tables(),before);
 assert.equal((await f.view(s)).photos.length,1);
 const completed=await f.operator(`jobs/${job.id}/complete`,{leaseToken:job.leaseToken,result:{saved:1,usable:1}});assert.equal(completed.status,200);assert.deepEqual((await completed.json()).job.progress,{saved:1,usable:0});
 const next=await f.claim();assert.equal((await f.captured(next,s)).status,200);
 const form=new FormData();form.set('leaseToken',next.leaseToken);form.set('sourceId',s.id);form.set('provenance','instagram_original');form.set('quality',JSON.stringify({sourceUrl:s.url,sourceVerification:'post-permalink-article'}));form.set('file',new Blob([bytes]),'original.png');
 const uploaded=await f.api(`operator/jobs/${next.id}/assets`,{method:'POST',body:form,headers:{authorization:'Bearer '+secret}});assert.equal(uploaded.status,201,await uploaded.clone().text());assert.equal((await uploaded.json()).asset.id,asset.id);
 assert.equal((await f.captured(next,s,[asset.id])).status,200);
 const done=await f.operator(`jobs/${next.id}/complete`,{leaseToken:next.leaseToken,result:{saved:1,usable:1}});assert.equal(done.status,200);assert.deepEqual((await done.json()).job.progress,{saved:1,usable:1});
 assert.deepEqual(f.row(s.id),originalSource);assert.deepEqual(f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(asset.id),originalAsset);
 assert.equal((await f.view(s)).photos[0].sourceSelection,'seller_selected');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,0);
});
