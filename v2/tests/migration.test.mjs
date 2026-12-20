import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,pbkdf2Sync} from 'node:crypto';
import {fixture,password,secret,seedCapacity} from './helpers.mjs';
import {migrateOwner,bootstrapPreview} from '../migrations/from-v1.mjs';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {png,mp4} from './media-fixtures.mjs';

const passwordHash=plain=>{const salt='ab'.repeat(16);return`pbkdf2-sha256:100000:${salt}:${pbkdf2Sync(plain,Buffer.from(salt,'hex'),100000,32,'sha256').toString('hex')}`;};
async function migrationFixture(t){
 const f=await fixture(t),accountId=randomUUID(),email='real-owner@example.test',hash=passwordHash(password);
 f.db.exec('CREATE TABLE seller_accounts(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL,password_hash TEXT NOT NULL,created_at INTEGER NOT NULL)');
 f.db.prepare('INSERT INTO seller_accounts VALUES(?,?,?,?,?)').run('password:'+accountId,email,'Existing owner',hash,f.now());
 const data={legacyAccountId:'password:'+accountId,email,shopName:'Prepared boutique',slug:'prepared-boutique',requestId:randomUUID(),profileUrl:'https://www.instagram.com/sample_boutique/'};
 return{...f,accountId,email,hash,data};
}
test('explicit migration preserves the exact owner password and creates shop, membership, theme and import atomically',async t=>{
 const f=await migrationFixture(t),result=await migrateOwner(f.env,f.data);
 assert.equal(result.migrated,true);assert.equal(result.accountId,f.accountId);assert.equal(result.shop.slug,'prepared-boutique');assert.ok(result.importJobId);
 const account=f.db.prepare('SELECT * FROM v2_accounts').get();assert.equal(account.email,f.email);assert.equal(account.password_hash,f.hash);assert.equal(account.display_name,'Existing owner');
 const membership=f.db.prepare('SELECT * FROM v2_memberships').get();assert.equal(membership.account_id,f.accountId);assert.equal(membership.shop_id,result.shop.id);assert.equal(membership.role,'owner');
 const theme=f.db.prepare('SELECT * FROM v2_themes').get();assert.equal(theme.shop_id,result.shop.id);assert.equal(JSON.parse(theme.config_json).headline,'Prepared boutique');
 assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM v2_sessions').get().count,0,'Migration grants no impersonated session');
 const job=f.db.prepare('SELECT * FROM v2_jobs').get();assert.equal(job.id,result.importJobId);assert.equal(job.status,'queued');assert.equal(job.shop_id,result.shop.id);assert.equal(JSON.parse(job.input_json).limit,30);
 const login=await f.call('auth/login',{method:'POST',data:{email:f.email,password}});assert.equal(login.status,200);assert.equal((await login.json()).shop.id,result.shop.id);
});
test('identical migration retries create no duplicate shop, account, job or membership',async t=>{
 const f=await migrationFixture(t),one=await migrateOwner(f.env,f.data),two=await migrateOwner(f.env,{...f.data});assert.deepEqual(two,one);
 for(const table of ['v2_accounts','v2_shops','v2_memberships','v2_themes','v2_jobs','v2_events'])assert.equal(f.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count,1,table);
});
test('reusing a migration request with changed shop inputs is rejected rather than silently returning another shop',async t=>{
 const f=await migrationFixture(t);await migrateOwner(f.env,f.data);
 for(const change of [{shopName:'Different shop'},{slug:'different-shop'},{profileUrl:'https://www.instagram.com/another_shop/'}])await assert.rejects(migrateOwner(f.env,{...f.data,...change}),error=>error.status===409);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM v2_shops').get().count,1);
});
test('migration requires the exact legacy owner and does not seize an independently registered v2 account',async t=>{
 const f=await migrationFixture(t);
 await assert.rejects(migrateOwner(f.env,{...f.data,email:'wrong-owner@example.test'}),error=>error.status===404);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM v2_accounts').get().count,0);
 const response=await f.signup(f.email),newAccount=(await response.json()).user,stored=f.db.prepare('SELECT password_hash FROM v2_accounts WHERE id=?').get(newAccount.id).password_hash;
 await assert.rejects(migrateOwner(f.env,f.data),error=>error.code==='account_conflict');assert.equal(f.db.prepare('SELECT password_hash FROM v2_accounts WHERE id=?').get(newAccount.id).password_hash,stored);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM v2_memberships').get().count,1);
});
test('a conflicting v2 account ID cannot receive another legacy owners shop',async t=>{
 const f=await migrationFixture(t);f.db.prepare('INSERT INTO v2_accounts(id,email,display_name,password_hash,created_at) VALUES(?,?,?,?,?)').run(f.accountId,'different-person@example.test','Different person',passwordHash('different password'),f.now());
 await assert.rejects(migrateOwner(f.env,f.data),error=>error.code==='account_conflict');assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM v2_shops').get().count,0);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM v2_memberships').get().count,0);
});
test('a failed migration rolls back every new record while keeping the legacy account',async t=>{
 const f=await migrationFixture(t);f.db.exec("CREATE TRIGGER reject_theme BEFORE INSERT ON v2_themes BEGIN SELECT RAISE(ABORT,'Simulated theme insert failure'); END");
 await assert.rejects(migrateOwner(f.env,f.data));for(const table of ['v2_accounts','v2_shops','v2_memberships','v2_themes','v2_jobs','v2_events'])assert.equal(f.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count,0,table);assert.equal(f.db.prepare('SELECT password_hash FROM seller_accounts').get().password_hash,f.hash);
});
test('migration retries preserve later v2 password changes and ordinary authentication needs no legacy tables',async t=>{
 const f=await migrationFixture(t),result=await migrateOwner(f.env,f.data),nextPassword='new independent password',nextHash=passwordHash(nextPassword);
 f.db.prepare('UPDATE v2_accounts SET password_hash=? WHERE id=?').run(nextHash,f.accountId);await migrateOwner(f.env,f.data);assert.equal(f.db.prepare('SELECT password_hash FROM v2_accounts').get().password_hash,nextHash);
 f.db.exec('DROP TABLE seller_accounts');const login=await f.call('auth/login',{method:'POST',data:{email:f.email,password:nextPassword}});assert.equal(login.status,200);assert.equal((await login.json()).shop.id,result.shop.id);
 const legacyPassword=await f.call('auth/login',{method:'POST',data:{email:f.email,password}});assert.equal(legacyPassword.status,401);
});

async function previewFixture(t){
 const f=await fixture(t);f.setTime(Date.now());const response=await f.signup(),cookie=f.cookies(response),identity=await response.json();
 const api=(path,options={})=>handleV2(f.request(path,options),f.env),seller=(path,options={})=>api(`shops/${identity.shop.id}/${path}`,{cookie,...options});
 let sequence=0;const source=async({bytes,provenance='instagram_original',ready=true,kind='photo'}={})=>{
  const id=randomUUID(),externalId=`PreviewSource${++sequence}`,stamp=new Date().toISOString();
  f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,caption,status,metadata_json,version,created_at,updated_at) VALUES(?,?,'instagram',?,?,'Original caption','captured','{}',1,?,?)").run(id,identity.shop.id,externalId,`https://www.instagram.com/reel/${externalId}/`,stamp,stamp);
  const asset=await putAsset(f.env,identity.shop.id,{bytes:bytes??(kind==='video'?mp4():png({colour:sequence+120})),provenance,sourcePostId:provenance==='seller_upload'?null:id});
  if(!ready)f.db.prepare("UPDATE v2_assets SET validation_status='pending' WHERE id=?").run(asset.id);
  f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,0)').run(id,asset.id);return{id,asset};
 };
 const request=entries=>({shopId:identity.shop.id,accountId:identity.user.id,requestId:randomUUID(),entries:entries.map((entry,index)=>({sourceId:entry.id,title:`Preview piece ${index+1}`}))});
 return{...f,...identity,cookie,api,seller,source,request};
}

test('private preview preparation is request-idempotent and creates only selected verified source products without publication',async t=>{
 const f=await previewFixture(t),one=await f.source(),two=await f.source(),data=f.request([one,two]);
 const denied=await f.api('operator/bootstrap-preview',{method:'POST',data});assert.equal(denied.status,401);
 const response=await f.api('operator/bootstrap-preview',{method:'POST',headers:{authorization:'Bearer '+secret},data});assert.equal(response.status,201,await response.clone().text());const result=await response.json();assert.equal(result.prepared,true);assert.deepEqual(result.productIds,[one.id,two.id]);
 const retry=await bootstrapPreview(f.env,{...data});assert.deepEqual(retry,result);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,2);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_events WHERE type='preview_prepared'").get().n,1);
 const products=f.db.prepare('SELECT * FROM v2_products ORDER BY title').all();assert.deepEqual(products.map(p=>p.status),['active','active']);assert.deepEqual(products.map(p=>p.cover_asset_id),[one.asset.id,two.asset.id]);assert.ok(products.every(p=>p.price_minor===null&&p.price_on_request===1&&p.sizes_json==='[]'));assert.equal(JSON.parse(products[0].reel_urls_json)[0],`https://www.instagram.com/reel/PreviewSource1/`);
 assert.equal(f.db.prepare('SELECT published_revision_id FROM v2_shops WHERE id=?').get(f.shop.id).published_revision_id,null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);assert.equal((await f.api('storefront/'+f.shop.slug)).status,404);assert.equal((await f.api('media/'+one.asset.id)).status,404);
});

test('preview retries and new preparation requests preserve seller edits and archived state',async t=>{
 const f=await previewFixture(t),source=await f.source(),data=f.request([source]);await bootstrapPreview(f.env,data);
 const product=(await(await f.seller('products/'+source.id)).json()).product;const edit=await f.seller('products/'+source.id,{method:'PATCH',data:{expectedVersion:product.version,title:'Seller selected name',description:'Confirmed shop description',status:'archived',priceOnRequest:false,priceMinor:890000,sizes:['M','L'],colour:'Dusty rose',fabric:'Net',work:'Hand embroidery'}});assert.equal(edit.status,200,await edit.clone().text());const expected=(await edit.json()).product;
 await bootstrapPreview(f.env,data);await bootstrapPreview(f.env,{...data,requestId:randomUUID(),entries:[{sourceId:source.id,title:'Replacement from importer'}]});
 const actual=(await(await f.seller('products/'+source.id)).json()).product;assert.deepEqual(actual,expected);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
 await assert.rejects(bootstrapPreview(f.env,{...data,entries:[{sourceId:source.id,title:'Changed request'}]}),error=>error.code==='preview_conflict');assert.deepEqual((await(await f.seller('products/'+source.id)).json()).product,expected);
});

test('private previews reject a foreign account, foreign shop source and read-only member without creating products',async t=>{
 const f=await previewFixture(t),source=await f.source(),data=f.request([source]),other=await f.signup('other-preview@example.test'),identity=await other.json();
 await assert.rejects(bootstrapPreview(f.env,{...data,accountId:identity.user.id}),error=>error.code==='shop_not_found');
 await assert.rejects(bootstrapPreview(f.env,{...data,shopId:identity.shop.id,accountId:identity.user.id}),error=>error.code==='source_not_found');
 f.db.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'viewer',?)").run(f.shop.id,identity.user.id,new Date().toISOString());
 await assert.rejects(bootstrapPreview(f.env,{...data,accountId:identity.user.id}),error=>error.code==='preview_forbidden');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,0);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_events WHERE type='preview_prepared'").get().n,0);
});

test('preview preflight rejects unusable or unverified media before changing any selected product',async t=>{
 const f=await previewFixture(t),valid=await f.source(),pending=await f.source({ready:false}),manual=await f.source({provenance:'seller_upload'}),video=await f.source({kind:'video'});
 for(const bad of [pending,manual,video]){
  await assert.rejects(bootstrapPreview(f.env,f.request([valid,bad])),error=>['image_required','unverified_source'].includes(error.code));assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,0);
 }
 await assert.rejects(bootstrapPreview(f.env,f.request([valid,valid])),error=>error.code==='invalid_preview');
 await assert.rejects(bootstrapPreview(f.env,{...f.request([valid]),entries:[{sourceId:valid.id,title:'Valid one'},{sourceId:randomUUID(),title:'Missing source'}]}),error=>error.code==='source_not_found');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
});

test('an original deduplicated against a manual upload needs exact source hash attestation before preview use',async t=>{
 const f=await previewFixture(t),source=await f.source({provenance:'seller_upload'}),data=f.request([source]),stamp=new Date().toISOString(),jobId=randomUUID(),digest=f.db.prepare('SELECT sha256 FROM v2_assets WHERE id=?').get(source.asset.id).sha256;
 f.db.prepare("INSERT INTO v2_jobs(id,shop_id,kind,status,stage,request_id,input_json,progress_json,attempts,created_at,updated_at) VALUES(?,?,'instagram_import','complete','ready_for_review',?,'{}','{}',1,?,?)").run(jobId,f.shop.id,randomUUID(),stamp,stamp);
 const addEvidence=hash=>f.db.prepare("INSERT INTO v2_job_stages(id,job_id,stage_key,source_id,stage,status,output_json,attempt_count,updated_at) VALUES(?,?,?,?, 'asset_attestation','complete',?,1,?) ON CONFLICT(job_id,stage_key) DO UPDATE SET output_json=excluded.output_json").run(randomUUID(),jobId,'asset:'+source.id+':'+source.asset.id,source.id,JSON.stringify({assetId:source.asset.id,sha256:hash,provenance:'instagram_original'}),stamp);
 addEvidence('a'.repeat(64));await assert.rejects(bootstrapPreview(f.env,data),error=>error.code==='unverified_source');addEvidence(digest);const result=await bootstrapPreview(f.env,data);assert.deepEqual(result.productIds,[source.id]);assert.equal(f.db.prepare('SELECT provenance FROM v2_assets WHERE id=?').get(source.asset.id).provenance,'seller_upload');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
});

test('a removed source link survives an operator retry and preserves the published dress', async t => {
 const f = await previewFixture(t);
 const source = await f.source();
 const originalRequest = f.request([source]);
 const receipt = await bootstrapPreview(f.env, originalRequest);
 const shopVersion = () => f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(f.shop.id).draft_version;
 const live = async () => (await (await f.api('storefront/' + f.shop.slug)).json()).storefront;
 const product = async () => (await (await f.seller('products/' + source.id)).json()).product;
 assert.equal((await f.seller('', {method:'PATCH', data:{expectedVersion:shopVersion(), whatsappNumber:'919876543210'}})).status, 200);
 assert.equal((await f.seller('publish', {method:'POST', data:{expectedVersion:shopVersion()}})).status, 200);
 const before = await live();
 const dress = await product();
 const fresh = await f.source();
 const list = (await (await f.seller('sources')).json()).sources;
 const corrected = await f.seller('sources/' + source.id + '/correct', {method:'POST', data:{
  fromProductId:source.id, toProductId:null, expectedSourceVersion:list.find(post => post.id === source.id).version
 }});
 assert.equal(corrected.status, 200, await corrected.clone().text());
 // An old receipt records what happened at that time. It cannot reapply the operation.
 assert.deepEqual(await bootstrapPreview(f.env, originalRequest), receipt);
 await assert.rejects(bootstrapPreview(f.env, f.request([fresh, source])), err => err.code === 'preview_conflict');
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n, 1);
 assert.deepEqual((await (await f.seller('sources')).json()).sources.find(post => post.id === source.id).productIds, []);
 assert.deepEqual(await product(), dress);
 assert.deepEqual(await live(), before);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n, 1);
});

function previewState(f) {
 const count = table => f.db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n;
 return {
  products: count('v2_products'), gallery: count('v2_product_media'), receipts: count('v2_events'),
  publications: count('v2_publications'),
  draftVersion: f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(f.shop.id).draft_version,
  sources: f.db.prepare('SELECT id,version,metadata_json FROM v2_sources ORDER BY id').all()
 };
}

test('bulk preview reserves the entire batch at capacity and counts only new products', async t => {
 const f = await previewFixture(t), sources = [await f.source(), await f.source()], request = f.request(sources);
 seedCapacity(f, {assets:0, products:499});
 const before = previewState(f);
 for (let i=0; i<2; i++) {
  await assert.rejects(bootstrapPreview(f.env, request), error => error.code === 'product_limit');
  assert.deepEqual(previewState(f), before);
 }
 f.db.prepare('DELETE FROM v2_products WHERE id=(SELECT id FROM v2_products LIMIT 1)').run();
 await bootstrapPreview(f.env, f.request([sources[0]]));
 await bootstrapPreview(f.env, request);
 assert.equal(previewState(f).products, 500);
 assert.deepEqual((await bootstrapPreview(f.env, request)).productIds, sources.map(s => s.id));
});

test('an interruption at receipt insertion rolls back products, galleries, links and versions', async t => {
 const f = await previewFixture(t), data = f.request([await f.source(), await f.source()]);
 const before = previewState(f);
 f.db.exec("CREATE TRIGGER stop_preview BEFORE INSERT ON v2_events WHEN NEW.type='preview_prepared' BEGIN SELECT RAISE(ABORT,'Interrupted'); END");
 await assert.rejects(bootstrapPreview(f.env, data), /Interrupted/);
 assert.deepEqual(previewState(f), before);
 f.db.exec('DROP TRIGGER stop_preview');
 const result = await bootstrapPreview(f.env, data);
 assert.equal(result.productIds.length, 2);
 assert.deepEqual(await bootstrapPreview(f.env, data), result);
});

test('twenty source previews accept concurrent identical saves and reject a conflicting receipt', async t => {
 const f = await previewFixture(t), sources = [];
 for (let i=0; i<20; i++) sources.push(await f.source());
 const data = f.request(sources), [one, two] = await Promise.all([bootstrapPreview(f.env, data), bootstrapPreview(f.env, data)]);
 assert.deepEqual(one, two);
 assert.deepEqual(one.productIds, sources.map(s => s.id));
 const saved = previewState(f);
 assert.equal(saved.products, 20);
 assert.equal(saved.gallery, 20);
 assert.equal(saved.publications, 0);
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM v2_events WHERE type='preview_prepared'").get().n, 1);
 await assert.rejects(bootstrapPreview(f.env, f.request([...sources, sources[0]])), error => error.code === 'invalid_preview');
 const changed = structuredClone(data);
 changed.entries[0].title = 'A different operation';
 await assert.rejects(bootstrapPreview(f.env, changed), error => error.code === 'preview_conflict');
 assert.deepEqual(previewState(f), saved);
});

for (const race of ['capacity','permission','source edit','photo readiness','source order','attestation withdrawal']) {
 test('operator preparation remains atomic after a concurrent ' + race + ' change', async t => {
  const f = await previewFixture(t), one = await f.source(), two = await f.source();
  if (race === 'capacity') seedCapacity(f, {assets:0, products:498});
  if (race === 'source order') {
   const photo = await putAsset(f.env,f.shop.id,{bytes:png({colour:91}),provenance:'instagram_original',sourcePostId:two.id});
   f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,1)').run(two.id, photo.id);
  }
  if (race === 'attestation withdrawal') {
   const job = randomUUID(), stamp = new Date().toISOString();
   f.db.prepare("UPDATE v2_assets SET provenance='seller_upload',source_post_id=NULL WHERE id=?").run(two.asset.id);
   f.db.prepare("INSERT INTO v2_jobs(id,shop_id,kind,status,stage,request_id,created_at,updated_at) VALUES(?,?,'instagram_import','complete','collect',?,?,?)").run(job,f.shop.id,randomUUID(),stamp,stamp);
   const sha = f.db.prepare('SELECT sha256 FROM v2_assets WHERE id=?').get(two.asset.id).sha256;
   const evidence = JSON.stringify({assetId:two.asset.id,sha256:sha,provenance:'instagram_original'});
   f.db.prepare("INSERT INTO v2_job_stages(id,job_id,stage_key,source_id,stage,status,output_json,updated_at) VALUES(?,?,?,?,'asset_attestation','complete',?,?)").run(randomUUID(),job,'original',two.id,evidence,stamp);
  }
  const data = f.request([one,two]), batch = f.env.DB.batch.bind(f.env.DB);
  let atCommit;
  f.env.DB.batch = async statements => {
   switch (race) {
    case 'capacity': seedCapacity(f, {assets:0,products:1}); break;
    case 'permission': f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=?").run(f.shop.id); break;
    case 'source edit': f.db.prepare('UPDATE v2_sources SET version=version+1 WHERE id=?').run(two.id); break;
    case 'photo readiness': f.db.prepare("UPDATE v2_assets SET validation_status='pending' WHERE id=?").run(two.asset.id); break;
    case 'source order': f.db.prepare('UPDATE v2_source_assets SET position=2 WHERE asset_id=?').run(two.asset.id); break;
    case 'attestation withdrawal': f.db.prepare("DELETE FROM v2_job_stages WHERE source_id=?").run(two.id); break;
   }
   atCommit = previewState(f);
   return batch(statements);
  };
  await assert.rejects(bootstrapPreview(f.env, data), error => ['product_limit','preview_forbidden','preview_conflict'].includes(error.code));
  assert.deepEqual(previewState(f), atCommit);
 });
}
