import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture, origin} from './helpers.mjs';
import {png, mp4} from './media-fixtures.mjs';
import {handleCatalog} from '../server/catalog.mjs';
import {handleMedia, putAsset, uploadAsset} from '../server/media.mjs';

async function setup(t) {
  const f = await fixture(t);
  const identity = await (await f.signup()).json();
  const addAccount = role => {
    const id = randomUUID();
    f.db.prepare('INSERT INTO v2_accounts(id,email,display_name,password_hash,created_at) VALUES(?,?,?,?,?)')
      .run(id, id + '@example.test', 'Synthetic upload collaborator', 'unused-fixture-only', Date.now());
    if (role) f.db.prepare('INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,?,?)')
      .run(identity.shop.id, id, role, new Date().toISOString());
    return {id};
  };
  const uploadRequest = (bytes = png(), shopId = identity.shop.id) => {
    const form = new FormData();
    form.set('origin', 'seller_upload');
    form.set('file', new Blob([bytes]), 'original.asset');
    return f.request(`shops/${shopId}/assets`, {method: 'POST', body: form});
  };
  const upload = async (user = identity.user, bytes = png(), shopId = identity.shop.id) => {
    const response = await uploadAsset(uploadRequest(bytes, shopId), f.env, shopId, user.id);
    assert.equal(response.status, 201);
    return (await response.json()).asset;
  };
  const state = () => {
    const tables = f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all();
    return {
      tables: Object.fromEntries(tables.map(({name}) => [name, f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()])),
      objects: [...f.objects].map(([key, value]) => [key, Buffer.from(value.bytes).toString('hex'), value.httpMetadata]),
    };
  };
  const restore = (user = identity.user, role = 'owner') => f.db.prepare('INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,?,?) ON CONFLICT(shop_id,account_id) DO UPDATE SET role=excluded.role')
    .run(identity.shop.id, user.id, role, new Date().toISOString());
  return {...f, ...identity, addAccount, uploadRequest, upload, state, restore};
}

test('owners and editors upload original bytes; repeated queued and leased videos keep one receipt and job', async t => {
  const f = await setup(t), editor = f.addAccount('editor');
  const photo = await f.upload(), samePhoto = await f.upload(editor);
  assert.equal(photo.validationStatus, 'ready');
  assert.equal(samePhoto.id, photo.id);
  const video = await f.upload(editor, mp4());
  assert.equal(video.validationStatus, 'pending');
  const job = f.db.prepare('SELECT * FROM v2_jobs WHERE request_id=?').get(video.id);
  assert.equal(job.status, 'queued');
  assert.equal((await f.upload(f.user, mp4())).id, video.id);
  f.db.prepare("UPDATE v2_jobs SET status='leased',attempts=2,lease_token_hash='existing-private-token',lease_expires_at=? WHERE id=?")
    .run(Date.now() + 60_000, job.id);
  const leased = f.state();
  assert.equal((await f.upload(editor, mp4())).id, video.id);
  assert.deepEqual(f.state(), leased);
  assert.equal(f.objects.size, 2);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_assets').get().n, 2);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 1);
  const routed = await handleCatalog(f.request(`shops/${f.shop.id}`), f.env, editor, f.shop.id);
  assert.equal((await routed.json()).shop.membershipRole, 'editor');
  const form = f.uploadRequest(png({colour: 12}));
  assert.equal((await handleCatalog(form, f.env, editor, f.shop.id, 'assets')).status, 201);
});

test('viewers cannot create, deduplicate or recover uploads and denial consumes no body or database/object writes', async t => {
  const f = await setup(t), viewer = f.addAccount('viewer');
  await f.upload();
  const video = await f.upload(f.user, mp4());
  f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(video.id);
  f.db.prepare("UPDATE v2_jobs SET status='failed',attempts=3,error_code='decode_failed' WHERE request_id=?").run(video.id);
  const before = f.state();
  for (const bytes of [png({colour: 13}), png(), mp4()]) {
    const request = f.uploadRequest(bytes);
    await assert.rejects(uploadAsset(request, f.env, f.shop.id, viewer.id), error => error.status === 403 && error.code === 'shop_edit_forbidden');
    assert.equal(request.bodyUsed, false);
    assert.deepEqual(f.state(), before);
  }
  await assert.rejects(handleCatalog(f.uploadRequest(), f.env, viewer, f.shop.id, 'assets'), error => error.status === 403);
  assert.deepEqual(f.state(), before);
});

test('foreign, revoked and unauthenticated upload identities leave all tenant data untouched', async t => {
  const f = await setup(t), foreign = f.addAccount(), revoked = f.addAccount('editor');
  f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id, revoked.id);
  const before = f.state();
  for (const accountId of [foreign.id, revoked.id, undefined]) {
    const request = f.uploadRequest();
    await assert.rejects(uploadAsset(request, f.env, f.shop.id, accountId), error => error.status === (accountId ? 404 : 401));
    assert.equal(request.bodyUsed, false);
    assert.deepEqual(f.state(), before);
  }
});

for (const mode of ['revoke', 'demote']) {
  test(`${mode} immediately before an asset insert fences the SQL and object write`, async t => {
    const f = await setup(t), prepare = f.DB.prepare;
    let intercepted = false;
    f.DB.prepare = sql => {
      const statement = prepare(sql);
      if (sql.startsWith('INSERT INTO v2_assets')) {
        const run = statement.run;
        statement.run = async () => {
          intercepted = true;
          if (mode === 'revoke') f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id, f.user.id);
          else f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id, f.user.id);
          return run();
        };
      }
      return statement;
    };
    await assert.rejects(f.upload(), error => error.status === (mode === 'revoke' ? 404 : 403));
    assert.equal(intercepted, true);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_assets').get().n, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 0);
    assert.equal(f.objects.size, 0);
  });
}

test('revocation during object storage leaves a private retryable receipt without finalization or validation work', async t => {
  const f = await setup(t), put = f.bucket.put;
  let interrupted = false;
  f.bucket.put = async (...args) => {
    interrupted = true;
    f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id, f.user.id);
    return put(...args);
  };
  await assert.rejects(f.upload(f.user, mp4()), error => error.status === 404);
  assert.equal(interrupted, true);
  const receipt = f.db.prepare('SELECT * FROM v2_assets').get();
  assert.equal(receipt.validation_status, 'uploading');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 0);
  await assert.rejects(handleMedia(new Request(origin + '/api/v2/media/' + receipt.id), f.env, receipt.id), error => error.status === 404);
  f.bucket.put = put;
  f.restore();
  const restored = await f.upload(f.user, mp4());
  assert.equal(restored.id, receipt.id);
  assert.equal(restored.validationStatus, 'pending');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_assets').get().n, 1);
  assert.equal(f.objects.size, 1);
  assert.equal(f.db.prepare('SELECT sha256 FROM v2_assets').get().sha256, receipt.sha256);
});

test('demotion just before finalization cannot make a partially stored photo ready', async t => {
  const f = await setup(t), prepare = f.DB.prepare;
  let intercepted = false;
  f.DB.prepare = sql => {
    const statement = prepare(sql);
    if (sql.startsWith('UPDATE v2_assets SET validation_status=?')) {
      const run = statement.run;
      statement.run = async () => {
        intercepted = true;
        f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id, f.user.id);
        return run();
      };
    }
    return statement;
  };
  await assert.rejects(f.upload(), error => error.status === 403);
  assert.equal(intercepted, true);
  assert.equal(f.db.prepare('SELECT validation_status FROM v2_assets').get().validation_status, 'uploading');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 0);
});

for (const terminal of [false, true]) {
  test(`demotion at ${terminal ? 'same-byte terminal recovery' : 'new-video validation queue'} batch makes every guarded mutation a no-op`, async t => {
    const f = await setup(t), video = await f.upload(f.user, mp4());
    if (terminal) {
      f.db.prepare("UPDATE v2_assets SET validation_status='rejected',quality_json=? WHERE id=?").run(JSON.stringify({reason: 'decode failed'}), video.id);
      f.db.prepare("UPDATE v2_jobs SET status='failed',attempts=3,error_code='decode_failed',lease_token_hash='old-token' WHERE request_id=?").run(video.id);
    } else f.db.prepare('DELETE FROM v2_jobs WHERE request_id=?').run(video.id);
    const assetsBefore = f.db.prepare('SELECT * FROM v2_assets').all(), jobsBefore = f.db.prepare('SELECT * FROM v2_jobs').all();
    const batch = f.DB.batch;
    let intercepted = false;
    f.DB.batch = async statements => {
      if (statements.some(statement => statement.sql.startsWith('INSERT INTO v2_jobs'))) {
        intercepted = true;
        f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id, f.user.id);
      }
      return batch(statements);
    };
    await assert.rejects(f.upload(f.user, mp4()), error => error.status === 403);
    assert.equal(intercepted, true);
    assert.deepEqual(f.db.prepare('SELECT * FROM v2_assets').all(), assetsBefore);
    assert.deepEqual(f.db.prepare('SELECT * FROM v2_jobs').all(), jobsBefore);
    f.DB.batch = batch;
    f.restore();
    assert.equal((await f.upload(f.user, mp4())).id, video.id);
    const job = f.db.prepare('SELECT * FROM v2_jobs').get();
    assert.equal(job.status, 'queued');
    assert.equal(job.attempts, 0);
    assert.equal(job.lease_token_hash, null);
    const recovered = f.state();
    await f.upload(f.user, mp4());
    assert.deepEqual(f.state(), recovered);
  });
}

test('partial object failures retain the original identity and are recoverable by another current editor', async t => {
  const f = await setup(t), editor = f.addAccount('editor');
  f.bucket.failPut = true;
  await assert.rejects(f.upload(f.user, mp4()), /Simulated bucket failure/);
  const receipt = f.db.prepare('SELECT * FROM v2_assets').get();
  assert.equal(receipt.validation_status, 'uploading');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 0);
  f.bucket.failPut = false;
  assert.equal((await f.upload(editor, mp4())).id, receipt.id);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_assets').get().n, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 1);
  assert.equal(f.objects.size, 1);
});

test('trusted source-media writes still obey worker lease guards without requiring a seller role or queueing manual validation', async t => {
  const f = await setup(t);
  f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id, f.user.id);
  // A worker guard is independent of seller membership and keeps its original 409 semantics.
  const guard = {sql: '1=?', args: [1]};
  const video = await putAsset(f.env, f.shop.id, {bytes: mp4(), provenance: 'instagram_original', guard});
  assert.equal(video.provenance, 'instagram_original');
  assert.equal(video.validationStatus, 'pending');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 0);
  const before = f.state();
  guard.args = [0];
  await assert.rejects(putAsset(f.env, f.shop.id, {bytes: png(), provenance: 'instagram_original', guard}), error => error.status === 409 && error.code === 'lease_expired');
  assert.deepEqual(f.state(), before);
});

test('refresh hides unfinished object-store reservations and cannot attach them, while exact-byte recovery reveals one saved asset', async t => {
  const f = await setup(t), editor = f.addAccount('editor'), viewer = f.addAccount('viewer'), saved = await f.upload(f.user, png({colour: 45}));
  const list = async user => (await (await handleCatalog(f.request(`shops/${f.shop.id}/assets`), f.env, user, f.shop.id, 'assets')).json()).assets;
  for (const bytes of [png({colour: 46}), mp4()]) {
    f.bucket.failPut = true;
    await assert.rejects(f.upload(f.user, bytes), /Simulated bucket failure/);
    const receipt = f.db.prepare("SELECT * FROM v2_assets WHERE validation_status='uploading'").get();
    assert.ok(receipt);
    assert.equal(f.objects.has(receipt.object_key), false);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs WHERE request_id=?').get(receipt.id).n, 0);
    for (const member of [f.user, editor, viewer]) {
      const assets = await list(member);
      assert.equal(assets.some(asset => asset.id === receipt.id), false);
      assert.equal(assets.some(asset => asset.id === saved.id), true);
    }
    const before = f.state();
    await assert.rejects(handleCatalog(f.request(`shops/${f.shop.id}/products`, {method: 'POST', data: {title: 'No unfinished media', media: [{assetId: receipt.id}]}}), f.env, f.user, f.shop.id, 'products'), error => error.status === 400 && error.code === 'foreign_media');
    assert.deepEqual(f.state(), before);
    f.bucket.failPut = false;
    const recovered = await f.upload(editor, bytes);
    assert.equal(recovered.id, receipt.id);
    assert.equal(recovered.validationStatus, receipt.kind === 'video' ? 'pending' : 'ready');
    assert.equal((await list(f.user)).filter(asset => asset.id === receipt.id).length, 1);
    assert.equal(f.db.prepare('SELECT sha256 FROM v2_assets WHERE id=?').get(receipt.id).sha256, receipt.sha256);
  }
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_assets').get().n, 3);
  assert.equal(f.objects.size, 3);
});

test('a lost upload acknowledgement is safely retried with the same bytes without duplicating media or video processing', async t => {
  const f = await setup(t), editor = f.addAccount('editor');
  for (const bytes of [png(), mp4()]) {
    const unreceived = await uploadAsset(f.uploadRequest(bytes), f.env, f.shop.id, f.user.id);
    assert.equal(unreceived.status, 201);
    // The server committed, but the caller never consumed the acknowledgement.
    await unreceived.body.cancel();
    const before = f.state(), receipt = f.db.prepare('SELECT * FROM v2_assets ORDER BY rowid DESC LIMIT 1').get();
    const retried = await f.upload(editor, bytes);
    assert.equal(retried.id, receipt.id);
    assert.deepEqual(f.state(), before);
  }
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_assets').get().n, 2);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 1);
  assert.equal(f.objects.size, 2);
});
