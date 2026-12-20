import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.mjs';
import {mergeFixture} from './merge-fixture.mjs';
import {publicationChanges} from '../server/publication-changes.mjs';
import {putAsset} from '../server/media.mjs';
import {png} from './media-fixtures.mjs';
import {checkComparison} from './publication-comparison-fixture.mjs';

test('publication comparison tracks equal-count replacements, eligibility, rollback and member isolation',async t=>{
 const {env}=await fixture(t);
 await checkComparison(await mergeFixture(env));
});

test('inconsistent snapshots or a changed draft never become an empty comparison',async t=>{
 const {env}=await fixture(t),f=await mergeFixture(env);
 const shop=await f.sql('SELECT * FROM v2_shops WHERE id=?',f.shop.id).first();
 await f.create('New draft');
 await assert.rejects(publicationChanges(env,shop,f.user.id),e=>e.status===409);
 const id=crypto.randomUUID();
 await f.sql('INSERT INTO v2_publications(id,shop_id,revision,snapshot_json,content_hash,published_by,created_at) VALUES(?,?,1,?,?,?,?)',id,shop.id,'{}','fixture',f.user.id,'2026-12-20').run();
 await f.sql('UPDATE v2_shops SET published_revision_id=? WHERE id=?',id,shop.id).run();
 for (const snapshot of ['{}','bad','{"products":["bad"]}']) {
  await f.sql('UPDATE v2_publications SET snapshot_json=? WHERE id=?',snapshot,id).run();
  const result=await f.call('publication-changes');
  assert.equal(result.status,503);
  assert.equal((await result.json()).error.code,'invalid_publication');
 }
});

test('the comparison rechecks membership and excludes a cover withdrawn without a draft edit',async t=>{
 const {env}=await fixture(t),f=await mergeFixture(env);
 const photo=await putAsset(env,f.shop.id,{bytes:png(),provenance:'seller_upload'});
 await f.create('Cover pending correction',{status:'active',media:[{assetId:photo.id}],coverAssetId:photo.id});
 const shop=await f.sql('SELECT * FROM v2_shops WHERE id=?',f.shop.id).first();
 const initial=await publicationChanges(env,shop,f.user.id);
 assert.equal(initial.addedCount,1);
 await f.sql("UPDATE v2_assets SET validation_status='rejected' WHERE id=?",photo.id).run();
 const withdrawn=await publicationChanges(env,shop,f.user.id);
 assert.equal(withdrawn.draftVersion,initial.draftVersion);
 assert.deepEqual(withdrawn.added,[]);
 assert.equal(withdrawn.blockedProductCount,1);
 await f.sql('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?',shop.id,f.user.id).run();
 await assert.rejects(publicationChanges(env,shop,f.user.id),e=>e.status===404);
});
