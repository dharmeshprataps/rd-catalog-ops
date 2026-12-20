import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {png,mp4} from './media-fixtures.mjs';

async function setup(t){
 const f=await fixture(t);f.setTime(Date.now());const registration=await f.signup(),cookie=f.cookies(registration),identity=await registration.json();
 const api=(path,options={})=>handleV2(f.request(path,options),f.env),call=(tail='',options={})=>api(`shops/${identity.shop.id}${tail?'/'+tail:''}`,{cookie,...options});
 const version=()=>f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(identity.shop.id).draft_version;
 const get=async()=>{const response=await call('readiness');assert.equal(response.status,200,await response.clone().text());return(await response.json()).readiness;};
 const create=async data=>{const response=await call('products',{method:'POST',data});assert.equal(response.status,201,await response.clone().text());return(await response.json()).product;};
 const ready=async()=>{await call('',{method:'PATCH',data:{expectedVersion:version(),whatsappNumber:'919876543210'}});const photo=await putAsset(f.env,identity.shop.id,{bytes:png()}),product=await create({title:'Ready piece',status:'active',media:[{assetId:photo.id}],coverAssetId:photo.id});return{photo,product};};
 return{...f,...identity,cookie,api,call,version,get,create,ready};
}

test('readiness reports missing saved details without mutation and agrees with publication errors',async t=>{
 const f=await setup(t),before=f.version(),first=await f.get();assert.equal(first.ready,false);assert.equal(first.canPublish,true);assert.equal(first.published,false);assert.equal(first.draftVersion,before);assert.deepEqual(first.checks.filter(c=>!c.complete).map(c=>c.id),['whatsapp','products']);assert.equal(first.checks.find(c=>c.id==='whatsapp').actions[0].field,'whatsappNumber');
 let result=await f.call('publish',{method:'POST',data:{expectedVersion:f.version()}});assert.equal((await result.json()).error.code,first.blockers[0].code);
 await f.call('',{method:'PATCH',data:{expectedVersion:f.version(),whatsappNumber:'919876543210'}});const second=await f.get();assert.deepEqual(second.checks.filter(c=>!c.complete).map(c=>c.id),['products']);result=await f.call('publish',{method:'POST',data:{expectedVersion:f.version()}});assert.equal((await result.json()).error.code,second.blockers[0].code);
 const stable=f.version();await f.get();assert.equal(f.version(),stable);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,0);
});

test('pending optional videos do not block photo publication, with unique counts and targeted cover correction',async t=>{
 const f=await setup(t),{photo,product}=await f.ready(),video=await putAsset(f.env,f.shop.id,{bytes:mp4()});
 await f.call('products/'+product.id,{method:'PATCH',data:{expectedVersion:product.version,media:[{assetId:photo.id},{assetId:video.id}],coverAssetId:photo.id}});
 const second=await f.create({title:'Needs cover',status:'active',media:[{assetId:photo.id},{assetId:video.id}],coverAssetId:null});let readiness=await f.get();assert.equal(readiness.ready,false);assert.equal(readiness.optionalVideos.pending,1);assert.equal(readiness.optionalVideos.rejected,0);assert.equal(readiness.checks.find(c=>c.id==='covers').actions[0].productId,second.id);
 const rejected=await f.call('publish',{method:'POST',data:{expectedVersion:f.version()}});assert.equal((await rejected.json()).error.code,'missing_cover');await f.call('products/'+second.id,{method:'PATCH',data:{expectedVersion:second.version,coverAssetId:photo.id}});
 readiness=await f.get();assert.equal(readiness.ready,true);assert.equal(readiness.optionalVideos.pending,1);assert.equal((await f.call('publish',{method:'POST',data:{expectedVersion:f.version()}})).status,200);assert.equal((await f.get()).published,true);
 const publicResponse=await f.api('storefront/'+f.shop.slug),snapshot=(await publicResponse.json()).storefront;assert.equal(snapshot.products.length,2);assert.ok(snapshot.products.every(p=>p.media.every(a=>a.kind==='photo')));assert.equal(snapshot.readiness,undefined);
 f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(video.id);readiness=await f.get();assert.equal(readiness.ready,true);assert.deepEqual(readiness.optionalVideos,{pending:0,rejected:1});
});

test('withdrawn branding and covers produce the same blockers as publishing and keep the previous revision',async t=>{
 const f=await setup(t),{photo}=await f.ready(),logo=await putAsset(f.env,f.shop.id,{bytes:png({colour:70})});await f.call('',{method:'PATCH',data:{expectedVersion:f.version(),logoAssetId:logo.id}});const publication=await(await f.call('publish',{method:'POST',data:{expectedVersion:f.version()}})).json();
 f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(logo.id);let readiness=await f.get();assert.equal(readiness.ready,false);assert.equal(readiness.blockers[0].code,'invalid_branding');assert.equal(readiness.checks.find(c=>c.id==='branding').actions[0].field,'pick-logo');let response=await f.call('publish',{method:'POST',data:{expectedVersion:f.version()}});assert.equal((await response.json()).error.code,'invalid_branding');
 f.db.prepare("UPDATE v2_assets SET validation_status='ready' WHERE id=?").run(logo.id);f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(photo.id);readiness=await f.get();assert.equal(readiness.blockers[0].code,'missing_cover');response=await f.call('publish',{method:'POST',data:{expectedVersion:f.version()}});assert.equal((await response.json()).error.code,'missing_cover');assert.equal(f.db.prepare('SELECT published_revision_id FROM v2_shops WHERE id=?').get(f.shop.id).published_revision_id,publication.publication.id);
});

test('publication readiness is membership-scoped and read access does not grant publishing rights',async t=>{
 const f=await setup(t);await f.ready();assert.equal((await f.api(`shops/${f.shop.id}/readiness`)).status,401);const other=await f.signup('other-readiness@example.test'),cookie=f.cookies(other);assert.equal((await f.call('readiness',{cookie})).status,404);
 f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id,f.user.id);const readiness=await f.get();assert.equal(readiness.ready,true);assert.equal(readiness.canPublish,false);assert.notEqual((await f.call('publish',{method:'POST',data:{expectedVersion:f.version()}})).status,200);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
});

test('a concurrent saved edit cannot produce a mixed-version readiness claim',async t=>{
 const f=await setup(t);await f.ready();const prepare=f.env.DB.prepare.bind(f.env.DB);f.env.DB.prepare=sql=>{const statement=prepare(sql);if(sql.includes('SELECT DISTINCT a.id,a.validation_status')){const all=statement.all.bind(statement);statement.all=async()=>{const result=await all();f.db.prepare('UPDATE v2_shops SET draft_version=draft_version+1 WHERE id=?').run(f.shop.id);return result;};}return statement;};const response=await f.call('readiness');assert.equal(response.status,409);assert.equal((await response.json()).error.code,'version_conflict');
});
