import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './helpers.mjs';
import {mergeFixture,verifyMergedGarment} from './merge-fixture.mjs';
import {putAsset} from '../server/media.mjs';
import {png} from './media-fixtures.mjs';

async function setup(t){
  const local=await fixture(t);
  return {...local,...await mergeFixture(local.env)};
}
function state(f){
  const tables=['v2_shops','v2_products','v2_product_media','v2_product_measurements','v2_sources','v2_events','v2_themes','v2_collections','v2_collection_products','v2_publications','v2_assets'];
  return Object.fromEntries(tables.map(name=>[name,f.db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()]));
}
test('merging keeps seller facts, reconciles source and merchandising links and replays after later edits',async t=>{
  const f=await setup(t);
  await verifyMergedGarment(f);
  assert.equal(f.objects.size,2);
  for(const [i,entry] of [...f.objects.values()].entries())assert.deepEqual(Buffer.from(entry.bytes),Buffer.from(png({colour:[14,29][i]})));
});

test('a failed receipt insert rolls back the entire operation and an identical retry succeeds once',async t=>{
  const f=await setup(t),a=await f.create('Retained'),b=await f.create('Duplicate');
  const {command}=await f.plan(a.id,b.id),before=state(f);
  f.db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON v2_events WHEN NEW.type='product_draft_merge' BEGIN SELECT RAISE(ABORT,'simulated lost write'); END");
  const failed=await f.merge(command);
  assert.ok(failed.status>=400);
  assert.deepEqual(state(f),before);
  f.db.exec('DROP TRIGGER fail_receipt');
  const replies=await Promise.all([f.merge(command),f.merge(command)]);
  const outcomes=await Promise.all(replies.map(r=>f.json(r)));
  assert.deepEqual(outcomes.map(r=>r.replayed).sort(),[false,true]);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_events WHERE type='product_draft_merge'").get().n,1);
});

test('changed drafts, viewer role and foreign shop prevent a merge without partial writes',async t=>{
  const f=await setup(t),a=await f.create('Keep'),b=await f.create('Archive');
  const {command}=await f.plan(a.id,b.id);
  await f.json(f.call('products/'+b.id,'PATCH',{expectedVersion:b.version,description:'Changed after preview'}));
  let before=state(f);
  assert.equal((await f.merge(command)).status,409);
  assert.deepEqual(state(f),before);
  const fresh=(await f.plan(a.id,b.id)).command;
  const other=await mergeFixture(f.env,'separate@example.test'),foreign=await other.create('Foreign dress');
  before=state(f);
  assert.equal((await other.merge(fresh)).status,404);
  assert.equal((await f.preview(a.id,foreign.id)).status,404);
  f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id,f.user.id);
  assert.equal((await f.merge(fresh)).status,403);
  assert.equal((await f.preview(a.id,b.id)).status,403);
  assert.deepEqual(state(f),before);
});

test('both participants must be distinct never-published drafts, including historical revisions',async t=>{
  const f=await setup(t),a=await f.create('First'),b=await f.create('Second');
  const {command}=await f.plan(a.id,b.id);
  const insertPublication=(revision,products)=>f.db.prepare('INSERT INTO v2_publications(id,shop_id,revision,snapshot_json,content_hash,published_by,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(randomUUID(),f.shop.id,revision,JSON.stringify({products}),String(revision),f.user.id,new Date().toISOString());
  insertPublication(1,[{id:b.id}]);
  insertPublication(2,[]);
  const before=state(f);
  for(const [left,right] of [[a,b],[b,a],[a,a]])assert.ok([400,409,422].includes((await f.preview(left.id,right.id)).status));
  assert.equal((await f.merge(command)).status,409);
  assert.deepEqual(state(f),before);
  const c=await f.create('Other');
  for(const status of ['active','archived']){
    f.db.prepare('UPDATE v2_products SET status=? WHERE id=?').run(status,c.id);
    assert.ok([400,409,422].includes((await f.preview(c.id,a.id)).status));
    assert.ok([400,409,422].includes((await f.preview(a.id,c.id)).status));
  }
});

test('a merged gallery or original link list above product limits never truncates seller work',async t=>{
  const f=await setup(t);
  const assets=[];
  for(let i=0;i<25;i++)assets.push(await putAsset(f.env,f.shop.id,{bytes:png({colour:100+i}),provenance:'seller_upload'}));
  const a=await f.create('Full gallery',{media:assets.slice(0,24).map(v=>({assetId:v.id}))});
  const b=await f.create('Extra view',{media:[{assetId:assets[24].id}]});
  const urls=Array.from({length:13},(_,i)=>'https://www.instagram.com/p/Source'+i+'/');
  const c=await f.create('Original links',{reelUrls:urls.slice(0,12)}),d=await f.create('Extra link',{reelUrls:urls.slice(12)});
  const before=state(f);
  for(const [left,right] of [[a,b],[c,d]])assert.ok([400,409,422].includes((await f.preview(left.id,right.id)).status));
  assert.deepEqual(state(f),before);
});

test('withdrawn media between the final read and the database transaction prevents a stale merge',async t=>{
  const f=await setup(t),photo=await putAsset(f.env,f.shop.id,{bytes:png({colour:73}),provenance:'seller_upload'});
  const a=await f.create('Survivor'),b=await f.create('Second',{media:[{assetId:photo.id}],coverAssetId:photo.id});
  const {command}=await f.plan(a.id,b.id);
  const before=state(f),batch=f.DB.batch;
  let revoked=false;
  f.DB.batch=statements=>{
    if(!revoked){
      revoked=true;
      f.db.prepare("UPDATE v2_assets SET validation_status='pending' WHERE id=?").run(photo.id);
    }
    return batch(statements);
  };
  assert.equal((await f.merge(command)).status,409);
  assert.equal(revoked,true);
  const after=state(f);
  assert.equal(after.v2_assets[0].validation_status,'pending');
  delete before.v2_assets;
  delete after.v2_assets;
  assert.deepEqual(after,before);
});

test('retry after an ambiguous committed response returns its receipt and preserves subsequent seller changes',async t=>{
  const f=await setup(t),a=await f.create('Kept'),b=await f.create('Archived');
  const {command}=await f.plan(a.id,b.id),batch=f.DB.batch;
  f.DB.batch=async statements=>{
    const results=await batch(statements);
    if(statements.some(s=>s.sql.includes('INSERT INTO v2_events'))){
      f.DB.batch=batch;
      throw Error('Connection ended after commit');
    }
    return results;
  };
  const first=await f.merge(command);
  // The service may reconcile during the initial request or let the client reconcile.
  assert.ok(first.status===200||first.status>=500);
  assert.equal((await f.get(b.id)).status,'archived');
  const saved=await f.get(a.id);
  await f.json(f.call('products/'+a.id,'PATCH',{expectedVersion:saved.version,title:'Edited after lost response'}));
  const before=state(f);
  assert.equal((await f.json(f.merge(command))).replayed,true);
  assert.deepEqual(state(f),before);
});

test('a post intentionally unlinked from its legacy dress stays unlinked and existing featured order survives',async t=>{
  const f=await setup(t),a=await f.create('Keep'),b=await f.create('Duplicate'),c=await f.create('Different garment');
  const stamp=new Date().toISOString(),sourceMetadata=JSON.stringify({productLinksExplicit:true,productIds:[c.id]});
  f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,metadata_json,created_at,updated_at) VALUES(?,?,'instagram','RemovedLink','https://www.instagram.com/p/RemovedLink/',?,?,?)")
    .run(b.id,f.shop.id,sourceMetadata,stamp,stamp);
  f.db.prepare("UPDATE v2_themes SET config_json=json_set(config_json,'$.featuredProductIds',json(?)) WHERE shop_id=?")
    .run(JSON.stringify([b.id,c.id,a.id]),f.shop.id);
  const coll=randomUUID();
  f.db.prepare('INSERT INTO v2_collections(id,shop_id,name,slug,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(coll,f.shop.id,'Edit','edit',stamp,stamp);
  const edge=f.db.prepare('INSERT INTO v2_collection_products(collection_id,product_id,position) VALUES(?,?,?)');
  [b.id,c.id,a.id].forEach((id,i)=>edge.run(coll,id,i));
  const {p,command}=await f.plan(a.id,b.id);
  assert.deepEqual(p.sources,[]);
  await f.json(f.merge(command));
  assert.deepEqual(f.db.prepare('SELECT product_id FROM v2_collection_products WHERE collection_id=? ORDER BY position').all(coll).map(v=>v.product_id),[c.id,a.id]);
  assert.deepEqual(JSON.parse(f.db.prepare('SELECT config_json FROM v2_themes WHERE shop_id=?').get(f.shop.id).config_json).featuredProductIds,[c.id,a.id]);
  assert.equal(f.db.prepare('SELECT metadata_json FROM v2_sources WHERE id=?').get(b.id).metadata_json,sourceMetadata);
});

test('preview rejects more than 100 linked posts and every post survives a permitted boundary merge',async t=>{
  const f=await setup(t),a=await f.create('Keep'),b=await f.create('Duplicate');
  const stamp=new Date().toISOString(),ids=[],metadata=JSON.stringify({productLinksExplicit:true,productIds:[b.id]});
  const insert=f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,metadata_json,created_at,updated_at) VALUES(?,?,'instagram',?,?,?,?,?)");
  for(let i=0;i<101;i++){
    const id=randomUUID();ids.push(id);
    insert.run(id,f.shop.id,'Fixture'+i,'https://www.instagram.com/p/Fixture'+i+'/',metadata,stamp,stamp);
  }
  const before=state(f);
  assert.equal((await f.preview(a.id,b.id)).status,409);
  assert.deepEqual(state(f),before);
  f.db.prepare('UPDATE v2_sources SET metadata_json=? WHERE id=?').run('{"productLinksExplicit":true,"productIds":[]}',ids[100]);
  const {p,command}=await f.plan(a.id,b.id);
  assert.equal(p.sources.length,100);
  await f.json(f.merge(command));
  const affected=f.db.prepare("SELECT count(*) n FROM v2_sources WHERE json_extract(metadata_json,'$.productIds[0]')=?").get(a.id);
  assert.equal(affected.n,100);
  assert.equal(f.db.prepare('SELECT count(*) n FROM v2_sources').get().n,101);
});
