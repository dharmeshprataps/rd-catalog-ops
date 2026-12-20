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
 const api=(path,options={})=>handleV2(f.request(path,options),f.env),call=(path,options={})=>api(`shops/${shopId}/${path}`,{cookie,...options}),post=(path,data,options={})=>call(path,{method:'POST',data,...options});
 const create=async data=>{const response=await post('products',{title:'Saved seller dress',...data});assert.equal(response.status,201,await response.clone().text());return(await response.json()).product;};
 const get=async product=>(await(await call('products/'+(product.id||product))).json()).product;
 const patch=async(product,data)=>{const response=await call('products/'+product.id,{method:'PATCH',data:{expectedVersion:product.version,...data}});assert.equal(response.status,200,await response.clone().text());return(await response.json()).product;};
 let serial=0,colour=10;
 const asset=async(kind='photo')=>{
  const bytes=kind==='photo'?png({colour:colour++}):mp4();if(kind==='video')bytes[bytes.length-1]=colour++;
  const saved=await putAsset(f.env,shopId,{bytes,provenance:'seller_upload'});
  if(kind==='video')f.db.prepare("UPDATE v2_assets SET validation_status='ready' WHERE id=?").run(saved.id);
  return{...saved,validationStatus:'ready'};
 };
 const source=async(kinds=['photo','video','photo','photo'])=>{
  const id=randomUUID(),externalId='SelectedPost'+serial++,stamp=new Date().toISOString(),url=`https://www.instagram.com/reel/${externalId}/`;
  f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,caption,status,metadata_json,version,created_at,updated_at) VALUES(?,?,'instagram',?,?,'Original post caption','captured',?,1,?,?)")
   .run(id,shopId,externalId,url,JSON.stringify({sourceVerification:'post-permalink-article',sellerNote:'preserve'}),stamp,stamp);
  const assets=[];for(const [position,kind]of kinds.entries()){const a=await asset(kind);assets.push(a);f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,?)').run(id,a.id,position);}
  return{id,url,assets};
 };
 const row=s=>f.db.prepare('SELECT * FROM v2_sources WHERE id=?').get(s.id),draft=()=>f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(shopId).draft_version;
 const command=(s,p,ids,extra={})=>({productId:p.id,expectedVersion:p.version,expectedSourceVersion:row(s).version,assetIds:ids.map(a=>a.id||a),requestId:randomUUID(),...extra});
 const send=(s,data,options={})=>post(`sources/${s.id}/attach`,data,options);
 const state=()=>Object.fromEntries(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all().map(({name})=>[name,f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
 const events=()=>f.db.prepare("SELECT * FROM v2_events WHERE type='source_media_attachment' ORDER BY id").all();
 return{...f,...identity,shopId,cookie,api,call,post,create,get,patch,asset,source,row,draft,command,send,state,events};
}

test('exact mixed-media selection appends in source order, preserves existing gallery/details/cover, and records one durable intent',async t=>{
 const f=await setup(t),cover=await f.asset(),shared=await f.asset(),p=await f.create({title:'Seller title',description:'Seller description',priceOnRequest:false,priceMinor:120000,sizes:['M'],media:[{assetId:shared.id,altText:'Shared photo for this dress'},{assetId:cover.id,altText:'Chosen cover'}],coverAssetId:cover.id,reelUrls:['https://www.instagram.com/reel/OriginalLink1/']}),s=await f.source();
 // One already-present original may be shared by a source without duplication.
 f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,4)').run(s.id,shared.id);
 const productBefore=f.db.prepare('SELECT * FROM v2_products WHERE id=?').get(p.id),assetsBefore=f.db.prepare('SELECT * FROM v2_assets ORDER BY id').all(),sourceBefore=f.row(s),draft=f.draft();
 const data=f.command(s,p,[s.assets[2],shared,s.assets[1]]),response=await f.send(s,data);assert.equal(response.status,200,await response.clone().text());
 const result=await response.json();assert.equal(result.reused,false);assert.equal(result.addedMedia,2);assert.equal(result.requestId,data.requestId);
 assert.deepEqual(result.product.media.map(a=>a.id),[shared.id,cover.id,s.assets[1].id,s.assets[2].id]);assert.equal(result.product.coverAssetId,cover.id);
 for(const key of ['title','description','priceMinor','priceOnRequest','sizes','measurements','status'])assert.deepEqual(result.product[key],p[key]);
 assert.deepEqual(result.product.media.slice(0,2),p.media);assert.deepEqual(result.product.reelUrls,[...p.reelUrls,s.url]);
 const after=f.db.prepare('SELECT * FROM v2_products WHERE id=?').get(p.id);for(const key of Object.keys(productBefore).filter(key=>!['version','reel_urls_json','updated_at'].includes(key)))assert.deepEqual(after[key],productBefore[key]);
 assert.deepEqual(f.db.prepare('SELECT * FROM v2_assets ORDER BY id').all(),assetsBefore);assert.equal(f.row(s).caption,sourceBefore.caption);assert.equal(sourceMetadata(f.row(s)).sellerNote,'preserve');assert.equal(f.row(s).version,2);assert.equal(f.draft(),draft+1);
 assert.equal(f.events().length,1);const receipt=JSON.parse(f.events()[0].payload_json);assert.deepEqual(receipt.selectedAssetIds,[s.assets[1].id,s.assets[2].id,shared.id]);assert.equal(receipt.addedMedia,2);
 const sourceView=(await(await f.call('sources?limit=25')).json()).sources[0];assert.deepEqual(sourceView.mediaOrder,[...s.assets.map(a=>a.id),shared.id]);assert.equal(Object.hasOwn(sourceView,'media'),false);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
});

test('separate intents allow different subsets per dress and later additions to a previously linked dress without duplicating its association',async t=>{
 const f=await setup(t),s=await f.source(),a=await f.create({title:'Dress A'}),b=await f.create({title:'Dress B'});
 const first=await f.send(s,f.command(s,a,[s.assets[0]]));assert.equal(first.status,200);
 const second=await f.send(s,f.command(s,b,[s.assets[2],s.assets[1]]));assert.equal(second.status,200);assert.deepEqual((await second.json()).product.media.map(a=>a.id),[s.assets[1].id,s.assets[2].id]);
 let current=await f.get(a);const additional=await f.send(s,f.command(s,current,[s.assets[3],s.assets[0]]));assert.equal(additional.status,200);
 const result=await additional.json();assert.equal(result.addedMedia,1);assert.deepEqual(result.product.media.map(a=>a.id),[s.assets[0].id,s.assets[3].id]);assert.deepEqual(sourceMetadata(f.row(s)).productIds,[a.id,b.id]);assert.equal(f.events().length,3);
 // A fresh explicit intent can act after a compatible old whole-post pairing.
 const old=await f.create({title:'Old whole-post dress'});assert.equal((await f.send(s,{productId:old.id,expectedVersion:old.version,expectedSourceVersion:f.row(s).version})).status,200);
 current=await f.get(old);current=await f.patch(current,{media:[{assetId:s.assets[0].id}],coverAssetId:null});
 const explicit=await f.send(s,f.command(s,current,[s.assets[1]]));assert.equal(explicit.status,200);assert.deepEqual((await explicit.json()).product.media.map(a=>a.id),[s.assets[0].id,s.assets[1].id]);
});

test('lost-ack receipt replay is read-only after removal, title/version advances, source reordering, link correction and archive',async t=>{
 const f=await setup(t),s=await f.source(),p=await f.create(),data=f.command(s,p,[s.assets[2],s.assets[1]]);
 assert.equal((await f.send(s,data)).status,200);let current=await f.get(p);
 current=await f.patch(current,{title:'Intentional later seller title',media:[],coverAssetId:null,reelUrls:[]});
 const corrected=await f.post(`sources/${s.id}/correct`,{fromProductId:p.id,toProductId:null,expectedSourceVersion:f.row(s).version});assert.equal(corrected.status,200);
 f.db.prepare('UPDATE v2_source_assets SET position=10-position WHERE source_id=?').run(s.id);
 f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(s.assets[1].id);
 current=await f.patch(current,{status:'archived'});
 const before=f.state(),retry=await f.send(s,{...data,assetIds:[...data.assetIds].reverse()});assert.equal(retry.status,200,await retry.clone().text());
 const result=await retry.json();assert.equal(result.reused,true);assert.equal(result.addedMedia,0);assert.equal(result.product.title,'Intentional later seller title');assert.equal(result.product.status,'archived');assert.deepEqual(result.product.media,[]);assert.deepEqual(result.product.reelUrls,[]);assert.deepEqual(result.source.productIds,[]);assert.deepEqual(f.state(),before);
});

test('request IDs reject changed source, destination, selection or version inputs and collisions with unrelated events without side effects',async t=>{
 const f=await setup(t),s=await f.source(),other=await f.source(['photo']),a=await f.create(),b=await f.create(),data=f.command(s,a,[s.assets[0]]);
 assert.equal((await f.send(s,data)).status,200);const before=f.state();
 for(const [post,payload]of [[s,{...data,assetIds:[s.assets[1].id]}],[s,{...data,productId:b.id}],[s,{...data,expectedVersion:2}],[s,{...data,expectedSourceVersion:2}],[other,data]]){
  const response=await f.send(post,payload);assert.equal(response.status,409);assert.equal((await response.json()).error.code,'attachment_request_conflict');assert.deepEqual(f.state(),before);
 }
 const id=randomUUID();f.db.prepare("INSERT INTO v2_events(id,shop_id,type,payload_json,created_at) VALUES(?,?,'unrelated_retained_event','{}',?)").run(id,f.shopId,new Date().toISOString());
 const collided=f.state(),response=await f.send(other,f.command(other,b,[other.assets[0]],{requestId:id}));assert.equal(response.status,409);assert.equal((await response.json()).error.code,'attachment_request_conflict');assert.deepEqual(f.state(),collided);
});

test('duplicate concurrent saves commit one receipt and no duplicate gallery entries; competing same-ID intents have one winner',async t=>{
 const f=await setup(t),s=await f.source(),p=await f.create(),data=f.command(s,p,[s.assets[0],s.assets[1]]),version=f.draft();
 const responses=await Promise.all([f.send(s,data),f.send(s,data)]);assert.deepEqual(responses.map(r=>r.status),[200,200]);assert.deepEqual((await Promise.all(responses.map(r=>r.json()))).map(b=>b.reused).sort(),[false,true]);
 assert.equal(f.draft(),version+1);assert.equal(f.events().length,1);assert.equal((await f.get(p)).media.length,2);
 const next=await f.source(),target=await f.create(),command=f.command(next,target,[next.assets[0]]),race=await Promise.all([f.send(next,command),f.send(next,{...command,assetIds:[next.assets[1].id]})]);
 assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);assert.equal((await f.get(target)).media.length,1);assert.equal(f.events().length,2);
});

test('a fresh selection already in the linked gallery records a fenced receipt without changing unpublished versions',async t=>{
 const f=await setup(t),s=await f.source(),p=await f.create();
 assert.equal((await f.send(s,{productId:p.id,expectedVersion:p.version})).status,200);
 const current=await f.get(p),data=f.command(s,current,[s.assets[1],s.assets[0]]),before=f.state();
 const responses=await Promise.all([f.send(s,data),f.send(s,data)]);assert.deepEqual(responses.map(r=>r.status),[200,200]);
 const results=await Promise.all(responses.map(r=>r.json()));assert.deepEqual(results.map(body=>body.reused).sort(),[false,true]);assert.deepEqual(results.map(body=>body.addedMedia),[0,0]);
 const after=f.state();for(const name of Object.keys(before).filter(name=>name!=='v2_events'))assert.deepEqual(after[name],before[name],name);
 assert.equal(f.events().length,1);assert.equal(JSON.parse(f.events()[0].payload_json).addedMedia,0);
 const edited=await f.patch(current,{media:[],coverAssetId:null}),removed=await f.post(`sources/${s.id}/correct`,{fromProductId:p.id,toProductId:null,expectedSourceVersion:f.row(s).version});assert.equal(removed.status,200);
 const changed=f.state(),replay=await f.send(s,data);assert.equal(replay.status,200);const result=await replay.json();assert.equal(result.reused,true);assert.equal(result.product.version,edited.version);assert.deepEqual(result.product.media,[]);assert.deepEqual(result.source.productIds,[]);assert.deepEqual(f.state(),changed);
});

test('even a no-change receipt rejects a source change at its atomic insert fence',async t=>{
 const f=await setup(t),s=await f.source(),p=await f.create();assert.equal((await f.send(s,{productId:p.id,expectedVersion:p.version})).status,200);
 const current=await f.get(p),data=f.command(s,current,[s.assets[0]]),batch=f.DB.batch,before=f.state();let fired=false;
 f.DB.batch=async statements=>{if(!fired&&statements[0]?.sql.includes('INSERT INTO v2_events')){fired=true;f.db.prepare('UPDATE v2_sources SET version=version+1 WHERE id=?').run(s.id);}return batch(statements);};
 const response=await f.send(s,data);assert.equal(fired,true);assert.equal(response.status,409);assert.equal(f.events().length,0);assert.deepEqual(f.state().v2_products,before.v2_products);assert.deepEqual(f.state().v2_shops,before.v2_shops);
});

test('exact selection rejects empty, duplicate, foreign-source, unsupported or not-ready files and malformed intents before mutations',async t=>{
 const f=await setup(t),s=await f.source(),p=await f.create(),other=await f.source(['photo']),data=f.command(s,p,[s.assets[0]]);
 for(const payload of [{...data,assetIds:[]},{...data,assetIds:[s.assets[0].id,s.assets[0].id]},{...data,assetIds:'all'},{...data,assetIds:Array.from({length:37},()=>randomUUID())},{...data,assetIds:[other.assets[0].id]},{...data,assetIds:[randomUUID()]},{...data,requestId:undefined},{...data,assetIds:undefined},{...data,expectedSourceVersion:undefined},{...data,requestId:'bad'},{...data,extra:true}]){
  const before=f.state(),response=await f.send(s,payload);assert.equal(response.status,400,await response.clone().text());assert.deepEqual(f.state(),before);
 }
 for(const [status,provenance]of [['pending','seller_upload'],['rejected','seller_upload'],['uploading','seller_upload'],['ready','browser_screenshot']]){
  f.db.prepare('UPDATE v2_assets SET validation_status=?,provenance=? WHERE id=?').run(status,provenance,s.assets[0].id);
  const before=f.state(),response=await f.send(s,data);assert.equal(response.status,400);assert.deepEqual(f.state(),before);
 }
});

test('selection and receipt replay require current owner/editor authority and never cross shops',async t=>{
 const f=await setup(t),s=await f.source(),p=await f.create(),data=f.command(s,p,[s.assets[0]]),registered=await f.signup('other-selection@example.test'),otherCookie=f.cookies(registered),other=await registered.json();
 const foreign=await f.api(`shops/${other.shop.id}/products`,{method:'POST',cookie:otherCookie,data:{title:'Foreign private dress'}}),foreignProduct=(await foreign.json()).product;
 for(const [payload,options,status]of [[data,{cookie:otherCookie},404],[data,{cookie:''},401],[{...data,productId:foreignProduct.id},{},404]]){
  const before=f.state(),response=await f.send(s,payload,options);assert.equal(response.status,status);assert.deepEqual(f.state(),before);
 }
 f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);
 let before=f.state();assert.equal((await f.send(s,data)).status,403);assert.deepEqual(f.state(),before);
 f.db.prepare("UPDATE v2_memberships SET role='editor' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);assert.equal((await f.send(s,data)).status,200);
 f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);before=f.state();assert.equal((await f.send(s,data)).status,403);assert.deepEqual(f.state(),before);
 f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shopId,f.user.id);before=f.state();assert.equal((await f.send(s,data)).status,404);assert.deepEqual(f.state(),before);
});

test('a request UUID cannot be reused for a different owned shop, while its original receipt remains private',async t=>{
 const f=await setup(t),s=await f.source(['photo']),p=await f.create(),data=f.command(s,p,s.assets);assert.equal((await f.send(s,data)).status,200);
 const registered=await f.signup('second-owned-selection@example.test'),cookie=f.cookies(registered),other=await registered.json(),stamp=new Date().toISOString(),sourceId=randomUUID(),asset=await putAsset(f.env,other.shop.id,{bytes:png({colour:245})});
 const created=await f.api(`shops/${other.shop.id}/products`,{method:'POST',cookie,data:{title:'Private second-shop dress'}}),product=(await created.json()).product;
 f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,created_at,updated_at) VALUES(?,?,'instagram','OtherOwnedPost','https://www.instagram.com/reel/OtherOwnedPost/',?,?)").run(sourceId,other.shop.id,stamp,stamp);
 f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,0)').run(sourceId,asset.id);
 const before=f.state(),response=await f.api(`shops/${other.shop.id}/sources/${sourceId}/attach`,{method:'POST',cookie,data:{productId:product.id,expectedVersion:product.version,expectedSourceVersion:1,assetIds:[asset.id],requestId:data.requestId}});
 assert.equal(response.status,409);const body=await response.json();assert.equal(body.error.code,'attachment_request_conflict');assert.equal(JSON.stringify(body).includes(p.id),false);assert.deepEqual(f.state(),before);
 // A malformed legacy cross-shop source edge never makes that file selectable.
 f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,1)').run(s.id,asset.id);
 const forged=f.state(),invalid=await f.send(s,f.command(s,await f.get(p),[asset.id]));assert.equal(invalid.status,400);assert.deepEqual(f.state(),forged);
});

test('the twenty-product source limit excludes new destinations but permits deliberate additional files for an existing destination',async t=>{
 const f=await setup(t),s=await f.source(['photo','photo']),products=[];for(let i=0;i<21;i++)products.push(await f.create({title:'Linked dress '+i}));
 f.db.prepare('UPDATE v2_sources SET metadata_json=? WHERE id=?').run(JSON.stringify({...sourceMetadata(f.row(s)),productIds:products.slice(0,20).map(p=>p.id),productLinksExplicit:true}),s.id);
 const before=f.state(),response=await f.send(s,f.command(s,products[20],[s.assets[0]]));assert.equal(response.status,429);assert.equal((await response.json()).error.code,'source_product_limit');assert.deepEqual(f.state(),before);
 const added=await f.send(s,f.command(s,products[0],[s.assets[1]]));assert.equal(added.status,200);assert.equal((await added.json()).addedMedia,1);assert.equal(sourceMetadata(f.row(s)).productIds.length,20);
});

test('a later real worker capture may reorder source files but cannot rebase a saved intent or restore a later gallery removal',async t=>{
 const f=await setup(t),s=await f.source(['photo','photo']),p=await f.create(),data=f.command(s,p,[s.assets[1],s.assets[0]]);assert.equal((await f.send(s,data)).status,200);
 let current=await f.get(p);assert.deepEqual(current.media.map(a=>a.id),s.assets.map(a=>a.id));current=await f.patch(current,{media:[{assetId:s.assets[1].id}],coverAssetId:null});
 assert.equal((await f.post('imports',{profileUrl:'https://www.instagram.com/synthetic_selection/',limit:3,requestId:randomUUID()})).status,201);
 const operator=(path,data)=>f.api('operator/'+path,{method:'POST',headers:{authorization:'Bearer '+secret},data}),job=(await(await operator('jobs/claim',{kinds:['instagram_import']})).json()).job;
 const externalId=f.row(s).external_id,capture=await operator(`jobs/${job.id}/source`,{leaseToken:job.leaseToken,externalId,url:s.url,caption:'A new capture',assetIds:[s.assets[1].id,s.assets[0].id]});assert.equal(capture.status,200,await capture.clone().text());
 const sourceView=(await(await f.call('sources?limit=25')).json()).sources[0];assert.deepEqual(sourceView.mediaOrder,[s.assets[1].id,s.assets[0].id]);
 const before=f.state(),retry=await f.send(s,data);assert.equal(retry.status,200);const result=await retry.json();assert.equal(result.reused,true);assert.deepEqual(result.product.media.map(a=>a.id),[s.assets[1].id]);assert.equal(result.product.version,current.version);assert.deepEqual(f.state(),before);
 const receipt=JSON.parse(f.events()[0].payload_json);assert.deepEqual(receipt.selectedAssetIds,s.assets.map(a=>a.id));
});

for(const race of ['revoke','demote','product','source','shop','withdraw','unlink','reorder','provenance','archive','kind'])test(`a racing ${race} change prevents all selected-media writes and its receipt`,async t=>{
 const f=await setup(t),s=await f.source(),p=await f.create(),data=f.command(s,p,[s.assets[0],s.assets[1]]),sourceBefore=f.row(s),draft=f.draft(),batch=f.DB.batch;
 let fired=false;
 f.DB.batch=async statements=>{
  if(!fired&&statements[0]?.sql.startsWith('UPDATE v2_shops SET draft_version')){
   fired=true;
   if(race==='revoke')f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shopId,f.user.id);
   if(race==='demote')f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shopId,f.user.id);
   if(race==='product')f.db.prepare('UPDATE v2_products SET version=version+1 WHERE id=?').run(p.id);
   if(race==='source')f.db.prepare('UPDATE v2_sources SET version=version+1 WHERE id=?').run(s.id);
   if(race==='shop')f.db.prepare('UPDATE v2_shops SET draft_version=draft_version+1 WHERE id=?').run(f.shopId);
   if(race==='withdraw')f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(s.assets[0].id);
   if(race==='unlink')f.db.prepare('DELETE FROM v2_source_assets WHERE source_id=? AND asset_id=?').run(s.id,s.assets[0].id);
   if(race==='reorder')f.db.prepare('UPDATE v2_source_assets SET position=99 WHERE source_id=? AND asset_id=?').run(s.id,s.assets[0].id);
   if(race==='provenance')f.db.prepare("UPDATE v2_assets SET provenance='browser_screenshot' WHERE id=?").run(s.assets[0].id);
   if(race==='archive')f.db.prepare("UPDATE v2_products SET status='archived',version=version+1 WHERE id=?").run(p.id);
   if(race==='kind')f.db.prepare("UPDATE v2_assets SET kind='photo' WHERE id=?").run(s.assets[1].id);
  }
  return batch(statements);
 };
 const response=await f.send(s,data);assert.equal(fired,true);assert.equal(response.status,race==='revoke'?404:race==='demote'?403:409,await response.clone().text());
 assert.equal(f.events().length,0);assert.equal((await f.call('products/'+p.id)).status,race==='revoke'?404:200);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_product_media WHERE product_id=?').get(p.id).n,0);
 assert.equal(f.row(s).metadata_json,sourceBefore.metadata_json);assert.equal(f.row(s).version,sourceBefore.version+(race==='source'?1:0));assert.equal(f.draft(),draft+(race==='shop'?1:0));
});

test('receipt failure rolls back a complete attachment and retries safely; selected gallery and link limits remain atomic',async t=>{
 const f=await setup(t),s=await f.source(),p=await f.create(),data=f.command(s,p,[s.assets[0],s.assets[1]]),before=f.state();
 f.db.exec("CREATE TRIGGER synthetic_attachment_interrupt BEFORE INSERT ON v2_events WHEN NEW.type='source_media_attachment' BEGIN SELECT RAISE(ABORT,'Synthetic receipt write failure'); END");
 assert.equal((await f.send(s,data)).status,503);assert.deepEqual(f.state(),before);f.db.exec('DROP TRIGGER synthetic_attachment_interrupt');assert.equal((await f.send(s,data)).status,200);
 const many=[];for(let i=0;i<24;i++)many.push(await f.asset());const full=await f.create({media:many.map(a=>({assetId:a.id})),coverAssetId:many[0].id}),limits=f.state();
 assert.equal((await f.send(s,f.command(s,full,[s.assets[0]]))).status,400);assert.deepEqual(f.state(),limits);
 const videoOnly=await f.send(s,f.command(s,full,[s.assets[1]]));assert.equal(videoOnly.status,200,'unselected photos do not consume the destination photo limit');
 const links=await f.create({reelUrls:Array.from({length:12},(_,i)=>`https://www.instagram.com/reel/LimitedLink${i}/`)}),linkBefore=f.state();
 assert.equal((await f.send(s,f.command(s,links,[s.assets[1]]))).status,400);assert.deepEqual(f.state(),linkBefore);
});

test('selected files remain private until explicit publication and older publication and rollback never borrow the newer subset',async t=>{
 const f=await setup(t),cover=await f.asset(),p=await f.create({title:'Published seller dress',status:'active',media:[{assetId:cover.id}],coverAssetId:cover.id}),s=await f.source();
 f.db.prepare("UPDATE v2_shops SET whatsapp_number='15555550123' WHERE id=?").run(f.shopId);
 assert.equal((await f.post('publish',{expectedVersion:f.draft()})).status,200);const live=await(await f.api('storefront/'+f.shop.slug)).json(),publication=f.db.prepare('SELECT id,snapshot_json FROM v2_publications').get();
 assert.equal((await f.send(s,f.command(s,p,[s.assets[2],s.assets[1]]))).status,200);assert.deepEqual(await(await f.api('storefront/'+f.shop.slug)).json(),live);
 assert.equal((await f.api('media/'+s.assets[1].id)).status,404);assert.equal((await f.api('media/'+s.assets[2].id)).status,404);assert.equal(f.db.prepare('SELECT snapshot_json FROM v2_publications WHERE id=?').get(publication.id).snapshot_json,publication.snapshot_json);
 assert.equal((await f.post('publish',{expectedVersion:f.draft()})).status,200);const updated=await(await f.api('storefront/'+f.shop.slug)).json();assert.deepEqual(updated.storefront.products[0].media.map(a=>a.id),[cover.id,s.assets[1].id,s.assets[2].id]);
 assert.equal((await f.api('media/'+s.assets[0].id)).status,404);assert.equal((await f.api('media/'+s.assets[1].id)).status,200);
 assert.equal((await f.post('publications/rollback',{expectedVersion:f.draft(),publicationId:publication.id})).status,200);
 const restored=await(await f.api('storefront/'+f.shop.slug)).json();assert.deepEqual(restored.storefront.products[0].media.map(a=>a.id),[cover.id]);assert.equal((await f.api('media/'+s.assets[1].id)).status,404);
});
