import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,secret} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {sourceMetadata} from '../server/source-links.mjs';
import {defaultMeasurements} from '../server/measurements.mjs';
import {png,mp4} from './media-fixtures.mjs';

async function setup(t){
 const f=await fixture(t);f.setTime(Date.now());
 const registered=await f.signup(),cookie=f.cookies(registered),identity=await registered.json(),shopId=identity.shop.id;
 const api=(path,options={})=>handleV2(f.request(path,options),f.env),call=(path,options={})=>api(`shops/${shopId}/${path}`,{cookie,...options}),post=(path,data,options={})=>call(path,{method:'POST',data,...options});
 let serial=0,colour=10;
 const source=async(kinds=['photo','video','photo','photo'],metadata={})=>{
  const id=randomUUID(),externalId='NewDraftPost'+serial++,stamp=new Date().toISOString(),url=`https://www.instagram.com/reel/${externalId}/`;
  f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,caption,status,metadata_json,version,created_at,updated_at) VALUES(?,?,'instagram',?,?,'Saved original caption','captured',?,1,?,?)")
   .run(id,shopId,externalId,url,JSON.stringify({sourceVerification:'post-permalink-article',sellerNote:'Preserve source details',...metadata}),stamp,stamp);
  const assets=[];for(const [position,kind]of kinds.entries()){
   const bytes=kind==='photo'?png({colour:colour++}):mp4();if(kind==='video')bytes[bytes.length-1]=colour++;
   const a=await putAsset(f.env,shopId,{bytes,provenance:'instagram_original',sourcePostId:id});if(kind==='video')f.db.prepare("UPDATE v2_assets SET validation_status='ready' WHERE id=?").run(a.id);
   assets.push({...a,validationStatus:'ready'});f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,?)').run(id,a.id,position);
  }
  return{id,url,externalId,assets};
 };
 const row=s=>f.db.prepare('SELECT * FROM v2_sources WHERE id=?').get(s.id),draft=()=>f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(shopId).draft_version;
 const command=(s,assets=s.assets,extra={})=>({title:'Selected new dress',expectedSourceVersion:row(s).version,assetIds:assets.map(a=>a.id||a),coverAssetId:assets.find(a=>a.kind==='photo')?.id,requestId:randomUUID(),...extra});
 const send=(s,data,options={})=>post(`sources/${s.id}/product`,data,options),get=async id=>(await(await call('products/'+id)).json()).product;
 const patch=async(p,data)=>{const result=await call('products/'+p.id,{method:'PATCH',data:{expectedVersion:p.version,...data}});assert.equal(result.status,200,await result.clone().text());return(await result.json()).product;};
 const state=()=>Object.fromEntries(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all().map(({name})=>[name,f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
 const receipts=()=>f.db.prepare("SELECT * FROM v2_events WHERE type='source_draft_created' ORDER BY id").all();
 return{...f,...identity,cookie,shopId,api,call,post,source,row,draft,command,send,get,patch,state,receipts};
}

test('explicit selected originals create one private draft in source order with a chosen selected cover and full current product projection',async t=>{
 const f=await setup(t),s=await f.source(undefined,{productLinksExplicit:true,productIds:[],lastProductCorrection:{kept:true}}),assets=f.db.prepare('SELECT * FROM v2_assets ORDER BY id').all(),original=f.row(s),draft=f.draft();
 const data=f.command(s,[s.assets[2],s.assets[1],s.assets[0]],{title:'  Rose embroidered dress  ',coverAssetId:s.assets[2].id}),response=await f.send(s,data);assert.equal(response.status,200,await response.clone().text());
 const result=await response.json(),p=result.product;assert.equal(result.reused,false);assert.equal(result.requestId,data.requestId);assert.notEqual(p.id,s.id);assert.equal(p.title,'Rose embroidered dress');assert.equal(p.status,'draft');assert.equal(p.coverAssetId,s.assets[2].id);
 assert.deepEqual(p.media.map(a=>a.id),s.assets.slice(0,3).map(a=>a.id));assert.deepEqual(p.media.map(a=>a.position),[0,1,2]);assert.equal(p.media[0].altText,'');assert.equal(Object.hasOwn(p.media[1],'altText'),false);assert.deepEqual(p.measurements,defaultMeasurements());assert.equal(p.priceOnRequest,true);assert.equal(p.priceMinor,null);assert.deepEqual(p.sizes,[]);assert.deepEqual(p.reelUrls,[s.url]);
 assert.deepEqual(p,await f.get(p.id));assert.deepEqual(result.source,{id:s.id,version:2,productIds:[p.id]});assert.equal(result.draftVersion,draft+1);assert.equal(f.draft(),draft+1);
 const source=f.row(s),metadata=sourceMetadata(source);for(const key of ['caption','canonical_url','created_at','status','provider','external_id'])assert.equal(source[key],original[key]);assert.equal(metadata.sellerNote,'Preserve source details');assert.deepEqual(metadata.lastProductCorrection,{kept:true});assert.equal(metadata.productLinksExplicit,true);
 assert.deepEqual(f.db.prepare('SELECT * FROM v2_assets ORDER BY id').all(),assets);assert.equal(f.objects.size,4);assert.equal(f.receipts().length,1);const receipt=JSON.parse(f.receipts()[0].payload_json);assert.equal(receipt.productId,p.id);assert.deepEqual(receipt.selectedAssetIds,s.assets.slice(0,3).map(a=>a.id));assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
 assert.equal((await f.api('media/'+s.assets[0].id)).status,404);
});

test('another explicit intent creates a separate dress and preserves earlier edits, while old whole-post calls keep their fast Create/Open behavior',async t=>{
 const f=await setup(t),s=await f.source(),first=await f.send(s,f.command(s,[s.assets[0],s.assets[1]]));assert.equal(first.status,200);let a=(await first.json()).product;
 a=await f.patch(a,{title:'Seller corrected first dress',description:'Keep this exact description',media:[],coverAssetId:null});
 const legacy=await f.send(s,{title:'Do not replace this dress'});assert.equal(legacy.status,200);assert.deepEqual((await legacy.json()).product,a);
 const second=await f.send(s,f.command(s,[s.assets[3],s.assets[2]],{title:'A different new dress',coverAssetId:s.assets[3].id}));assert.equal(second.status,200);const b=(await second.json()).product;assert.notEqual(b.id,a.id);assert.equal(b.status,'draft');assert.deepEqual(b.media.map(a=>a.id),[s.assets[2].id,s.assets[3].id]);assert.deepEqual(await f.get(a.id),a);assert.deepEqual(sourceMetadata(f.row(s)).productIds,[a.id,b.id]);
 const before=f.state(),ambiguous=await f.send(s,{});assert.equal(ambiguous.status,409);assert.equal((await ambiguous.json()).error.code,'source_has_products');assert.deepEqual(f.state(),before);
 const oldSource=await f.source(['photo']),old=await f.send(oldSource,{});assert.equal(old.status,200);assert.equal((await old.json()).product.id,oldSource.id);assert.equal(f.receipts().length,2);
});

test('duplicate or ambiguous explicit saves create exactly one draft and receipt, and conflicting same-ID saves cannot change the winner',async t=>{
 const f=await setup(t),s=await f.source(),data=f.command(s,[s.assets[0],s.assets[1]]),draft=f.draft(),responses=await Promise.all([f.send(s,data),f.send(s,data)]);
 assert.deepEqual(responses.map(r=>r.status),[200,200]);const bodies=await Promise.all(responses.map(r=>r.json()));assert.equal(bodies[0].product.id,bodies[1].product.id);assert.deepEqual(bodies.map(b=>b.reused).sort(),[false,true]);assert.equal(f.receipts().length,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,1);assert.equal(f.draft(),draft+1);
 const before=f.state(),reordered=await f.send(s,{...data,assetIds:[...data.assetIds].reverse()});assert.equal(reordered.status,200);assert.equal((await reordered.json()).reused,true);assert.deepEqual(f.state(),before);
 const next=await f.source(),command=f.command(next,[next.assets[0]]),race=await Promise.all([f.send(next,command),f.send(next,{...command,title:'Competing title'})]);assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);assert.equal(f.receipts().length,2);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,2);
});

test('exact receipt replay preserves later title, gallery removal, archive, withdrawn originals and corrected source links',async t=>{
 const f=await setup(t),s=await f.source(),data=f.command(s,[s.assets[0],s.assets[1]]),created=await f.send(s,data);assert.equal(created.status,200);let p=(await created.json()).product;
 p=await f.patch(p,{title:'Later seller title',description:'Seller-owned',media:[],coverAssetId:null,reelUrls:[],status:'archived'});
 assert.equal((await f.post(`sources/${s.id}/correct`,{fromProductId:p.id,toProductId:null,expectedSourceVersion:f.row(s).version})).status,200);
 f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(s.assets[0].id);f.db.prepare('UPDATE v2_source_assets SET position=10-position WHERE source_id=?').run(s.id);
 const before=f.state(),retry=await f.send(s,data);assert.equal(retry.status,200);const body=await retry.json();assert.equal(body.reused,true);assert.deepEqual(body.product,p);assert.deepEqual(body.source.productIds,[]);assert.deepEqual(f.state(),before);
});

test('request reuse with changed title, cover, selected files, source or precondition conflicts without changing records',async t=>{
 const f=await setup(t),s=await f.source(),other=await f.source(),data=f.command(s,[s.assets[0],s.assets[2]]);assert.equal((await f.send(s,data)).status,200);const before=f.state();
 for(const [source,payload]of [[s,{...data,title:'Different title'}],[s,{...data,coverAssetId:s.assets[2].id}],[s,{...data,assetIds:[s.assets[0].id]}],[s,{...data,expectedSourceVersion:2}],[other,data]]){
  const response=await f.send(source,payload);assert.equal(response.status,409);assert.equal((await response.json()).error.code,'source_create_request_conflict');assert.deepEqual(f.state(),before);
 }
 const id=randomUUID();f.db.prepare("INSERT INTO v2_events(id,shop_id,type,payload_json,created_at) VALUES(?,?,'source_media_attachment','{}',?)").run(id,f.shopId,new Date().toISOString());
 const collided=f.state(),response=await f.send(other,f.command(other,[other.assets[0]],{requestId:id}));assert.equal(response.status,409);assert.equal((await response.json()).error.code,'source_create_request_conflict');assert.deepEqual(f.state(),collided);
});

test('empty, malformed, stale, video-only, foreign-source or invalid-cover selections leave no partial draft or receipt',async t=>{
 const f=await setup(t),s=await f.source(),other=await f.source(['photo']),data=f.command(s,[s.assets[0]]);
 for(const payload of [{...data,title:undefined},{...data,title:' '},{...data,assetIds:[]},{...data,assetIds:[s.assets[0].id,s.assets[0].id]},{...data,assetIds:[other.assets[0].id]},{...data,assetIds:[s.assets[1].id],coverAssetId:s.assets[1].id},{...data,coverAssetId:s.assets[2].id},{...data,assetIds:[s.assets[0].id,s.assets[1].id],coverAssetId:s.assets[1].id},{...data,assetIds:undefined},{...data,coverAssetId:undefined},{...data,requestId:undefined},{...data,expectedSourceVersion:undefined},{...data,requestId:'bad'},{...data,status:'active'},{...data,priceMinor:100}]){
  const before=f.state(),response=await f.send(s,payload);assert.equal(response.status,400,await response.clone().text());assert.deepEqual(f.state(),before);
 }
 const before=f.state(),stale=await f.send(s,{...data,expectedSourceVersion:2});assert.equal(stale.status,409);assert.deepEqual(f.state(),before);
 for(const [status,provenance]of [['pending','instagram_original'],['rejected','instagram_original'],['uploading','instagram_original'],['ready','browser_screenshot']]){
  f.db.prepare('UPDATE v2_assets SET validation_status=?,provenance=? WHERE id=?').run(status,provenance,s.assets[0].id);const state=f.state(),response=await f.send(s,data);assert.equal(response.status,400);assert.deepEqual(f.state(),state);
 }
});

test('new-draft writes and exact replay require current owner/editor membership and reject foreign assets and request receipts',async t=>{
 const f=await setup(t),s=await f.source(),data=f.command(s,[s.assets[0]]),registered=await f.signup('foreign-new-draft@example.test'),other=await registered.json(),otherCookie=f.cookies(registered),asset=await putAsset(f.env,other.shop.id,{bytes:png({colour:245})});
 f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,99)').run(s.id,asset.id);
 for(const [payload,options,status]of [[data,{cookie:otherCookie},404],[data,{cookie:''},401],[{...data,assetIds:[asset.id],coverAssetId:asset.id},{},400]]){const before=f.state(),response=await f.send(s,payload,options);assert.equal(response.status,status);assert.deepEqual(f.state(),before);}
 f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);let before=f.state();assert.equal((await f.send(s,data)).status,403);assert.deepEqual(f.state(),before);
 f.db.prepare("UPDATE v2_memberships SET role='editor' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);assert.equal((await f.send(s,data)).status,200);
 f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);before=f.state();assert.equal((await f.send(s,data)).status,403);assert.deepEqual(f.state(),before);
 f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shopId,f.user.id);before=f.state();assert.equal((await f.send(s,data)).status,404);assert.deepEqual(f.state(),before);
});

for(const race of ['revoke','demote','source','shop','withdraw','unlink','reorder','provenance','cover_kind','noncover_kind'])test(`a racing ${race} change atomically prevents selected draft, media, link and receipt`,async t=>{
 const f=await setup(t),s=await f.source(),data=f.command(s,[s.assets[0],s.assets[1]]),before=f.row(s),draft=f.draft(),batch=f.DB.batch;let fired=false;
 f.DB.batch=async statements=>{if(!fired&&statements[0]?.sql.startsWith('UPDATE v2_shops SET draft_version')){
  fired=true;
  if(race==='revoke')f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shopId,f.user.id);
  if(race==='demote')f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);
  if(race==='source')f.db.prepare('UPDATE v2_sources SET version=version+1 WHERE id=?').run(s.id);
  if(race==='shop')f.db.prepare('UPDATE v2_shops SET draft_version=draft_version+1 WHERE id=?').run(f.shopId);
  if(race==='withdraw')f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(s.assets[0].id);
  if(race==='unlink')f.db.prepare('DELETE FROM v2_source_assets WHERE source_id=? AND asset_id=?').run(s.id,s.assets[0].id);
  if(race==='reorder')f.db.prepare('UPDATE v2_source_assets SET position=99 WHERE source_id=? AND asset_id=?').run(s.id,s.assets[0].id);
  if(race==='provenance')f.db.prepare("UPDATE v2_assets SET provenance='browser_screenshot' WHERE id=?").run(s.assets[0].id);
  if(race==='cover_kind')f.db.prepare("UPDATE v2_assets SET kind='video' WHERE id=?").run(s.assets[0].id);
  if(race==='noncover_kind')f.db.prepare("UPDATE v2_assets SET kind='photo' WHERE id=?").run(s.assets[1].id);
 }return batch(statements);};
 const response=await f.send(s,data);assert.equal(fired,true);assert.equal(response.status,race==='revoke'?404:race==='demote'?403:409,await response.clone().text());assert.equal(f.receipts().length,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_product_media').get().n,0);assert.equal(f.row(s).metadata_json,before.metadata_json);assert.equal(f.row(s).version,1+(race==='source'?1:0));assert.equal(f.draft(),draft+(race==='shop'?1:0));
});

for(const access of ['revoke','demote'])test(`a committed draft followed by ${access} denial reconciles through the original receipt after access is restored`,async t=>{
 const f=await setup(t),s=await f.source(),data=f.command(s,[s.assets[0]]),batch=f.DB.batch;let committed=false;
 f.DB.batch=async statements=>{const result=await batch(statements);if(!committed&&statements[0]?.sql.startsWith('UPDATE v2_shops SET draft_version')){
  committed=true;if(access==='revoke')f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shopId,f.user.id);
  else f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);
 }return result;};
 const first=await f.send(s,data);assert.equal(committed,true);assert.equal(first.status,access==='revoke'?404:403);assert.equal(f.receipts().length,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,1);
 const productId=JSON.parse(f.receipts()[0].payload_json).productId;assert.equal((await first.text()).includes(productId),false);
 if(access==='revoke')f.db.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'owner',?)").run(f.shopId,f.user.id,new Date().toISOString());
 else f.db.prepare("UPDATE v2_memberships SET role='owner' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);
 const before=f.state(),retry=await f.send(s,data);assert.equal(retry.status,200);const body=await retry.json();assert.equal(body.reused,true);assert.equal(body.product.id,productId);assert.deepEqual(f.state(),before);
});

test('the receipt is part of the creation transaction, so an interrupted receipt write rolls back every new row and retry works',async t=>{
 const f=await setup(t),s=await f.source(),data=f.command(s,[s.assets[0],s.assets[1]]),before=f.state();
 f.db.exec("CREATE TRIGGER synthetic_new_draft_interrupt BEFORE INSERT ON v2_events WHEN NEW.type='source_draft_created' BEGIN SELECT RAISE(ABORT,'Synthetic interrupted new draft'); END");assert.equal((await f.send(s,data)).status,503);assert.deepEqual(f.state(),before);f.db.exec('DROP TRIGGER synthetic_new_draft_interrupt');assert.equal((await f.send(s,data)).status,200);assert.equal(f.receipts().length,1);
});

test('source and gallery limits reject full explicit creation without inventing another product',async t=>{
 const f=await setup(t),s=await f.source(),stamp=new Date().toISOString(),ids=[];for(let i=0;i<20;i++){const id=randomUUID();ids.push(id);f.db.prepare('INSERT INTO v2_products(id,shop_id,title,created_at,updated_at) VALUES(?,?,?,?,?)').run(id,f.shopId,'Existing linked dress '+i,stamp,stamp);}
 f.db.prepare('UPDATE v2_sources SET metadata_json=? WHERE id=?').run(JSON.stringify({...sourceMetadata(f.row(s)),productIds:ids,productLinksExplicit:true}),s.id);let before=f.state(),response=await f.send(s,f.command(s,[s.assets[0]]));assert.equal(response.status,429);assert.equal((await response.json()).error.code,'source_product_limit');assert.deepEqual(f.state(),before);
 const tooManyPhotos=await f.source(Array(25).fill('photo'));before=f.state();response=await f.send(tooManyPhotos,f.command(tooManyPhotos));assert.equal(response.status,400);assert.equal((await response.json()).error.code,'source_gallery_limit');assert.deepEqual(f.state(),before);
 const tooManyVideos=await f.source(['photo',...Array(13).fill('video')]);before=f.state();response=await f.send(tooManyVideos,f.command(tooManyVideos));assert.equal(response.status,400);assert.equal((await response.json()).error.code,'source_gallery_limit');assert.deepEqual(f.state(),before);
});

test('the atomic 500-product cap catches a final-slot race without partial draft or source mutation',async t=>{
 const f=await setup(t),s=await f.source(['photo']),stamp=new Date().toISOString(),insert=f.db.prepare('INSERT INTO v2_products(id,shop_id,title,created_at,updated_at) VALUES(?,?,?,?,?)');for(let i=0;i<499;i++)insert.run(randomUUID(),f.shopId,'Existing dress '+i,stamp,stamp);
 const original=f.row(s),draft=f.draft(),batch=f.DB.batch;let fired=false;
 f.DB.batch=async statements=>{if(!fired&&statements[0]?.sql.startsWith('UPDATE v2_shops SET draft_version')){fired=true;insert.run(randomUUID(),f.shopId,'Final competing dress',stamp,stamp);}return batch(statements);};
 let response=await f.send(s,f.command(s));assert.equal(response.status,429);assert.equal((await response.json()).error.code,'product_limit');assert.equal(fired,true);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,500);assert.equal(f.receipts().length,0);assert.deepEqual(f.row(s),original);assert.equal(f.draft(),draft);
 const before=f.state();response=await f.send(s,f.command(s));assert.equal(response.status,429);assert.deepEqual(f.state(),before);
});

test('worker reimport and old Create/Open do not duplicate selected drafts or restore files on exact intent replay',async t=>{
 const f=await setup(t),s=await f.source(['photo','photo']),data=f.command(s,[s.assets[0]]),first=await f.send(s,data);let p=(await first.json()).product;p=await f.patch(p,{title:'Later seller title',media:[],coverAssetId:null});
 const second=await f.send(s,f.command(s,[s.assets[1]],{title:'Second private dress'}));assert.equal(second.status,200);const other=(await second.json()).product;
 assert.equal((await f.post('imports',{profileUrl:'https://www.instagram.com/synthetic_new_drafts/',limit:3,requestId:randomUUID()})).status,201);const operator=(path,data)=>f.api('operator/'+path,{method:'POST',headers:{authorization:'Bearer '+secret},data}),job=(await(await operator('jobs/claim',{kinds:['instagram_import']})).json()).job;
 const capture=await operator(`jobs/${job.id}/source`,{leaseToken:job.leaseToken,externalId:s.externalId,url:s.url,caption:'New capture details',assetIds:[s.assets[1].id,s.assets[0].id]});assert.equal(capture.status,200);
 const before=f.state(),retry=await f.send(s,data);assert.equal(retry.status,200);assert.deepEqual((await retry.json()).product,p);assert.deepEqual(f.state(),before);assert.equal((await f.send(s,{})).status,409);assert.deepEqual(await f.get(other.id),other);assert.equal(f.receipts().length,2);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,2);
});

test('new selected drafts leave the published catalogue and its snapshot unchanged, including shared original bytes',async t=>{
 const f=await setup(t),s=await f.source(['photo','photo']),created=await f.post('products',{title:'Already published dress',status:'active',media:[{assetId:s.assets[0].id,altText:'Existing description'}],coverAssetId:s.assets[0].id});assert.equal(created.status,201);const published=(await created.json()).product;
 f.db.prepare("UPDATE v2_shops SET whatsapp_number='15555550123' WHERE id=?").run(f.shopId);assert.equal((await f.post('publish',{expectedVersion:f.draft()})).status,200);const live=await(await f.api('storefront/'+f.shop.slug)).json(),snapshots=f.db.prepare('SELECT * FROM v2_publications').all(),old=await f.get(published.id);
 const response=await f.send(s,f.command(s));assert.equal(response.status,200);const draft=(await response.json()).product;assert.equal(draft.status,'draft');assert.notEqual(draft.id,published.id);assert.deepEqual(await f.get(published.id),old);assert.deepEqual(await(await f.api('storefront/'+f.shop.slug)).json(),live);assert.deepEqual(f.db.prepare('SELECT * FROM v2_publications').all(),snapshots);assert.equal((await f.api('media/'+s.assets[1].id)).status,404);
 const preview=await(await f.call('preview')).json();assert.deepEqual(preview.storefront.products.map(p=>p.id),[published.id]);
});
