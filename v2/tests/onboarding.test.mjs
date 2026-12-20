import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,secret} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {png,mp4} from './media-fixtures.mjs';
import {shopActionUrl} from '../web/shop-board.mjs';

async function setup(t){
 const f=await fixture(t);f.setTime(Date.now());const registration=await f.signup(),cookie=f.cookies(registration),identity=await registration.json();
 const api=(path,options={})=>handleV2(f.request(path,options),f.env);
 const call=(tail='',options={})=>api(`shops/${identity.shop.id}${tail?'/'+tail:''}`,{cookie,...options});
 const version=()=>f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(identity.shop.id).draft_version;
 const get=async()=>{const response=await call('onboarding');assert.equal(response.status,200,await response.clone().text());return(await response.json()).onboarding;};
 const create=async data=>{const response=await call('products',{method:'POST',data});assert.equal(response.status,201,await response.clone().text());return(await response.json()).product;};
 const contact=async()=>{const response=await call('',{method:'PATCH',data:{expectedVersion:version(),whatsappNumber:'919876543210'}});assert.equal(response.status,200);};
 const source=(assetIds=[],shopId=identity.shop.id)=>{const id=randomUUID(),stamp=new Date().toISOString();f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,caption,status,metadata_json,created_at,updated_at) VALUES(?,?,'instagram',?,?,'Private source caption','captured','{}',?,?)").run(id,shopId,id,'https://www.instagram.com/reel/SourceTest123/',stamp,stamp);for(const [index,assetId]of assetIds.entries())f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,?)').run(id,assetId,index);return id;};
 const job=(kind,status,shopId=identity.shop.id)=>{const id=randomUUID(),stamp=new Date().toISOString();f.db.prepare('INSERT INTO v2_jobs(id,shop_id,kind,status,stage,request_id,input_json,progress_json,lease_token_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,shopId,kind,status,'collect',randomUUID(),JSON.stringify({private:'operator-private-input'}),'{}','operator-private-lease',stamp,stamp);return id;};
 const state=()=>JSON.stringify(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all().map(({name})=>[name,f.db.prepare('SELECT * FROM '+name).all()]));
 return{...f,...identity,cookie,api,call,version,get,create,contact,source,job,state};
}

test('new-shop onboarding reflects saved state without mutation, inferred contact or public output',async t=>{
 const f=await setup(t),before=f.state(),overview=await f.get();
 assert.equal(overview.total,4);assert.equal(overview.completedCount,0);assert.equal(overview.draftVersion,f.version());assert.equal(overview.published,false);assert.equal(overview.canEdit,true);assert.equal(overview.canPublish,true);
 assert.deepEqual(overview.counts,{readyPhotos:0,readyVideos:0,sources:0,usableSources:0,products:0,draftProducts:0,activeProducts:0,importsActive:0,importsPaused:0});
 assert.deepEqual(overview.steps.map(step=>[step.id,step.complete]),[['contact',false],['content',false],['product',false],['publish',false]]);
 assert.equal(overview.nextAction.view,'settings');assert.equal(overview.nextAction.field,'whatsappNumber');assert.equal(overview.publication.ready,false);assert.equal(f.state(),before);assert.equal(f.objects.size,0);
 assert.deepEqual(overview.optional.map(item=>item.id),['appearance','measurements']);
 const output=JSON.stringify(overview);for(const field of ['password_hash','lease_token','object_key','token_hash',secret,'seller@example.test','9454882288'])assert.ok(!output.includes(field),field);
 const publicResponse=await f.api('storefront/'+f.shop.slug);assert.equal(publicResponse.status,404);assert.ok(!(await publicResponse.text()).includes('onboarding'));
 f.db.prepare("UPDATE v2_shops SET name='' WHERE id=?").run(f.shop.id);assert.equal((await f.get()).nextAction.field,'name');
});

test('content guidance reuses saved usable sources and Instagram progress, excluding manual video jobs',async t=>{
 const f=await setup(t);await f.contact();f.job('media_validation','queued');f.job('media_validation','failed');
 let overview=await f.get();assert.equal(overview.counts.importsActive,0);assert.equal(overview.counts.importsPaused,0);assert.equal(overview.nextAction.view,'media');
 const stopped=f.job('instagram_import','partial');overview=await f.get();assert.equal(overview.counts.importsPaused,1);assert.equal(overview.nextAction.view,'imports');assert.match(overview.nextAction.label,/resume/);
 const queued=f.job('instagram_import','queued');overview=await f.get();assert.equal(overview.counts.importsActive,1);assert.match(overview.nextAction.label,/Track/);
 const photo=await putAsset(f.env,f.shop.id,{bytes:png()});f.source([photo.id]);f.source([photo.id]);f.source();
 const before=f.state();overview=await f.get();assert.equal(overview.counts.readyPhotos,1);assert.equal(overview.counts.sources,3);assert.equal(overview.counts.usableSources,2);assert.equal(overview.steps.find(step=>step.id==='content').complete,true);assert.equal(overview.nextAction.view,'imports');assert.match(overview.nextAction.label,/Create a product/);assert.equal(f.state(),before);
 assert.equal(f.db.prepare('SELECT status FROM v2_jobs WHERE id=?').get(stopped).status,'partial');assert.equal(f.db.prepare('SELECT status FROM v2_jobs WHERE id=?').get(queued).status,'queued');
 assert.ok(!JSON.stringify(overview).includes('operator-private'));assert.ok(!JSON.stringify(overview).includes('Private source caption'));
});

test('first-product guidance selects an exact draft and shared missing-cover correction',async t=>{
 const f=await setup(t);await f.contact();const video=await putAsset(f.env,f.shop.id,{bytes:mp4()});let overview=await f.get();assert.equal(overview.counts.readyVideos,0);assert.equal(overview.steps.find(step=>step.id==='content').complete,false);assert.equal(overview.counts.importsActive,0);
 const photo=await putAsset(f.env,f.shop.id,{bytes:png()}),draft=await f.create({title:'Saved private draft',media:[{assetId:photo.id}],coverAssetId:photo.id});overview=await f.get();assert.equal(overview.counts.products,1);assert.equal(overview.counts.draftProducts,1);assert.equal(overview.counts.activeProducts,0);assert.equal(overview.nextAction.productId,draft.id);
 const missing=await f.create({title:'Cover needs review',status:'active',media:[{assetId:photo.id},{assetId:video.id}],coverAssetId:null});overview=await f.get();assert.equal(overview.steps.find(step=>step.id==='product').complete,false);assert.equal(overview.nextAction.productId,missing.id);assert.equal(overview.publication.blockers.find(blocker=>blocker.code==='missing_cover').message,'Choose a ready photo cover for Cover needs review.');
 await f.call('products/'+missing.id,{method:'PATCH',data:{expectedVersion:missing.version,coverAssetId:photo.id}});overview=await f.get();assert.equal(overview.steps.find(step=>step.id==='product').complete,true);assert.equal(overview.completedCount,3);assert.equal(overview.publication.ready,true);assert.equal(overview.nextAction.view,'website');
 assert.equal((await f.call('publish',{method:'POST',data:{expectedVersion:f.version()}})).status,200);const publicSnapshot=(await(await f.api('storefront/'+f.shop.slug)).json()).storefront;assert.ok(publicSnapshot.products.every(product=>product.media.every(asset=>asset.kind==='photo')));
});

test('appearance and measurements are optional; invalid selected branding routes to the existing correction',async t=>{
 const f=await setup(t);await f.contact();const photo=await putAsset(f.env,f.shop.id,{bytes:png()}),product=await f.create({title:'Ready with no style or measurements',status:'active',media:[{assetId:photo.id}],coverAssetId:photo.id});let overview=await f.get();assert.equal(overview.publication.ready,true);assert.equal(overview.completedCount,3);
 const logo=await putAsset(f.env,f.shop.id,{bytes:png({colour:90})});await f.call('',{method:'PATCH',data:{expectedVersion:f.version(),logoAssetId:logo.id}});f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(logo.id);
 overview=await f.get();assert.equal(overview.publication.ready,false);assert.equal(overview.publication.blockers[0].code,'invalid_branding');assert.equal(overview.nextAction.view,'website');assert.equal(overview.nextAction.field,'pick-logo');assert.equal(overview.steps.find(step=>step.id==='product').complete,true);
 f.db.prepare("UPDATE v2_assets SET validation_status='ready' WHERE id=?").run(logo.id);f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(photo.id);overview=await f.get();assert.equal(overview.counts.readyPhotos,1,'The separate logo photo remains in the library');assert.equal(overview.steps.find(step=>step.id==='product').complete,false);assert.equal(overview.steps.find(step=>step.id==='product').action.productId,product.id);
});

test('published shops can finish onboarding while later drafts stay private and archived products stay out of setup counts',async t=>{
 const f=await setup(t);await f.contact();const photo=await putAsset(f.env,f.shop.id,{bytes:png()}),product=await f.create({title:'Published name',status:'active',media:[{assetId:photo.id}],coverAssetId:photo.id});
 const published=await f.call('publish',{method:'POST',data:{expectedVersion:f.version()}});assert.equal(published.status,200);await f.call('products/'+product.id,{method:'PATCH',data:{expectedVersion:product.version,title:'UNPUBLISHED DRAFT NAME'}});await f.create({title:'Never published',media:[{assetId:photo.id}],coverAssetId:photo.id});await f.create({title:'Archived private product',status:'archived'});
 const overview=await f.get();assert.equal(overview.published,true);assert.equal(overview.completedCount,4);assert.equal(overview.nextAction,null);assert.deepEqual([overview.counts.products,overview.counts.draftProducts,overview.counts.activeProducts],[2,1,1]);assert.match(overview.steps.find(step=>step.id==='publish').detail,/Saved draft changes stay private/);
 const snapshot=(await(await f.api('storefront/'+f.shop.slug)).json()).storefront;assert.equal(snapshot.products.length,1);assert.equal(snapshot.products[0].title,'Published name');assert.equal(snapshot.onboarding,undefined);
});

test('onboarding is membership-scoped, read-only for every role and excludes foreign linked assets',async t=>{
 const f=await setup(t);assert.equal((await f.api(`shops/${f.shop.id}/onboarding`)).status,401);const second=await f.signup('other-onboarding@example.test'),otherCookie=f.cookies(second),other=await second.json();assert.equal((await f.call('onboarding',{cookie:otherCookie})).status,404);
 const photo=await putAsset(f.env,other.shop.id,{bytes:png()});f.source([photo.id]);f.job('instagram_import','queued',other.shop.id);let overview=await f.get();assert.equal(overview.counts.readyPhotos,0);assert.equal(overview.counts.usableSources,0);assert.equal(overview.counts.importsActive,0);
 f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id,f.user.id);const before=f.state();overview=await f.get();assert.equal(overview.canEdit,false);assert.equal(overview.canPublish,false);assert.equal((await f.call('onboarding',{method:'POST',data:{}})).status,405);assert.equal((await f.call('onboarding',{method:'HEAD'})).status,405);assert.equal(f.state(),before);
 f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id,f.user.id);assert.equal((await f.call('onboarding')).status,404);
});

test('a concurrent saved edit cannot return a mixed-version onboarding overview',async t=>{
 const f=await setup(t),prepare=f.env.DB.prepare.bind(f.env.DB);let changed=false;
 f.env.DB.prepare=sql=>{const statement=prepare(sql);if(sql.includes('AS imports_paused')){const original=statement.first.bind(statement);statement.first=async()=>{const result=await original();if(!changed){changed=true;f.db.prepare('UPDATE v2_shops SET draft_version=draft_version+1 WHERE id=?').run(f.shop.id);}return result;};}return statement;};
 const response=await f.call('onboarding');assert.equal(changed,true);assert.equal(response.status,409);assert.equal((await response.json()).error.code,'version_conflict');
});

test('overview lookup failures are bounded errors rather than fabricated zero progress',async t=>{
 const f=await setup(t),prepare=f.env.DB.prepare.bind(f.env.DB);
 f.env.DB.prepare=sql=>{if(sql.includes('AS imports_paused'))throw Error('private database location '+secret);return prepare(sql);};
 const response=await f.call('onboarding');assert.equal(response.status,503);const result=await response.json();assert.equal(result.onboarding,undefined);assert.equal(result.error.code,'temporarily_unavailable');assert.ok(!JSON.stringify(result).includes(secret));
});

test('board progress agrees with the publish check without loading garment descriptions, galleries or collections',async t=>{
 const f=await setup(t);
 const photo=await putAsset(f.env,f.shop.id,{bytes:png()});
 const product=await f.create({title:'Gallery dress',status:'active',coverAssetId:photo.id,media:[{assetId:photo.id}]});
 async function compare(){
  const response=await f.call('readiness');
  assert.equal(response.status,200);
  const {readiness}=await response.json();
  const prepare=f.env.DB.prepare.bind(f.env.DB),queries=[];
  f.env.DB.prepare=sql=>{queries.push(sql);return prepare(sql);};
  let overview;
  try{overview=await f.get();}finally{f.env.DB.prepare=prepare;}
  assert.deepEqual(overview.publication,{ready:readiness.ready,blockers:readiness.blockers});
  assert.ok(queries.every(sql=>!/v2_collections|v2_collection_products|v2_themes|v2_product_measurements|SELECT p\.\*/i.test(sql)));
 }
 await compare();
 await f.contact();
 await compare();
 // The same ready shop asset is no longer in this product's gallery.
 f.db.prepare('DELETE FROM v2_product_media WHERE product_id=? AND asset_id=?').run(product.id,photo.id);
 await compare();
 const overview=await f.get();
 assert.equal(overview.nextAction.productId,product.id);
});

test('board actions retain both identities for every supported shop slug',()=>{
 const shop={id:randomUUID(),slug:'bridal--studio'},productId=randomUUID();
 const url=new URL(shopActionUrl(shop,{view:'collection',productId}),'https://catalog-v2.example');
 assert.equal(url.pathname,'/v2/seller/bridal--studio');
 assert.equal(url.searchParams.get('shopId'),shop.id);
 assert.equal(url.searchParams.get('edit'),productId);
 assert.equal(url.searchParams.get('view'),'collection');
 const settings=new URL(shopActionUrl(shop,{view:'settings',field:'whatsappNumber'}),url);
 assert.equal(settings.searchParams.get('field'),'whatsappNumber');
 assert.equal(settings.searchParams.get('edit'),null);
 assert.throws(()=>shopActionUrl({...shop,slug:'different/shop'}));
});
