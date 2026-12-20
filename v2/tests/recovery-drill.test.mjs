import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { localRuntime } from '../dev/runtime.mjs';
import { handleV2 } from '../server/app.mjs';
import { putAsset } from '../server/media.mjs';
import { png } from './media-fixtures.mjs';

const dbFile = 'catalogue.sqlite';
const identity = { email: 'recovery@example.test', password: 'disposable recovery fixture' };
const origin = 'https://recovery.example.test';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function client(env) {
  let cookie = '';
  return async function request(path, { method = 'GET', data, expected = 200, access = 'seller' } = {}) {
    const headers = { origin };
    if (access === 'seller') headers.cookie = cookie;
    if (access === 'operator') headers.authorization = 'Bearer ' + env.CATALOG_V2_WORKER_SECRET;
    if (data !== undefined) headers['content-type'] = 'application/json';
    const result = await handleV2(new Request(origin + '/api/v2/' + path, {
      headers, method, body: JSON.stringify(data)
    }), env);
    assert.equal(result.status, expected, path + ': ' + (result.ok ? '' : await result.clone().text()));
    if (path === 'auth/signup' || path === 'auth/login') {
      cookie = result.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    }
    if (result.headers.get('content-type')?.includes('application/json')) return result.json();
    return Buffer.from(await result.arrayBuffer());
  };
}

// Only called on paths created by this drill under its own private temporary root.
async function coldBackup(source, archive) {
  await mkdir(archive);
  const db = new DatabaseSync(join(source, dbFile), { readOnly: true });
  try {
    db.prepare('VACUUM INTO ?').run(join(archive, dbFile));
  } finally {
    db.close();
  }
  await cp(join(source, 'objects'), join(archive, 'objects'), { recursive: true });
  return digest(await readFile(join(archive, dbFile)));
}

async function verifyCopy(directory, expectedDatabaseDigest) {
  const file = join(directory, dbFile);
  assert.equal(digest(await readFile(file)), expectedDatabaseDigest, 'Database snapshot digest changed');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const assets = db.prepare('SELECT id, shop_id, object_key, sha256, byte_size FROM v2_assets').all();
    for (const asset of assets) {
      assert.match(asset.shop_id, /^[a-f0-9-]{36}$/);
      assert.match(asset.sha256, /^[a-f0-9]{64}$/);
      assert.equal(asset.object_key, 'v2/' + asset.shop_id + '/assets/' + asset.sha256);
      const object = join(directory, 'objects', asset.object_key);
      const error = 'Recover original for asset ' + asset.id + ' at ' + asset.object_key;
      let bytes;
      try {
        bytes = await readFile(object);
      } catch (cause) {
        throw new Error(error, { cause });
      }
      assert.equal(bytes.length, asset.byte_size, error);
      assert.equal(digest(bytes), asset.sha256, error);
    }
    return assets;
  } finally {
    db.close();
  }
}

async function restore(archive, target, expectedDigest) {
  // Reserve a new destination. Validation failure leaves this directory empty.
  // Only a verified staging directory can replace it.
  await mkdir(target);
  const stage = await mkdtemp(target + '-staging-');
  try {
    await copyFile(join(archive, dbFile), join(stage, dbFile));
    await cp(join(archive, 'objects'), join(stage, 'objects'), { recursive: true });
    const assets = await verifyCopy(stage, expectedDigest);
    await rename(stage, target);
    return assets;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

test('restore the last storefront, private edits, original files and an interrupted import together', async t => {
  const root = await mkdtemp(join(tmpdir(), 'rd-catalogue-restore-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source'), archive = join(root, 'backup'), target = join(root, 'restored');
  const env = await localRuntime(source);
  const api = client(env);
  const publicBytes = png(), privateBytes = png({ colour: 80 });
  let shop, product, publicPhoto, privatePhoto, job, savedSource, before, oldLease;
  try {
    ({ shop } = await api('auth/signup', { method: 'POST', data: identity, expected: 201 }));
    const route = 'shops/' + shop.id;
    await api(route, { method: 'PATCH', data: { expectedVersion: shop.draftVersion, whatsappNumber: '12025550123' } });
    publicPhoto = await putAsset(env, shop.id, { bytes: publicBytes });
    privatePhoto = await putAsset(env, shop.id, { bytes: privateBytes });
    ({ product } = await api(route + '/products', { method: 'POST', expected: 201, data: {
      title: 'Published dress', status: 'active', coverAssetId: publicPhoto.id, media: [{ assetId: publicPhoto.id }]
    } }));
    const { readiness } = await api(route + '/readiness');
    await api(route + '/publish', { method: 'POST', data: { expectedVersion: readiness.draftVersion } });
    await api(route + '/products/' + product.id, { method: 'PATCH', data: {
      expectedVersion: product.version, title: 'Private seller correction',
      coverAssetId: privatePhoto.id, media: [{ assetId: privatePhoto.id }]
    } });
    ({ job } = await api(route + '/imports', { method: 'POST', expected: 201, data: {
      profileUrl: 'https://www.instagram.com/recovery_fixture/', limit: 30, requestId: randomUUID()
    } }));
    const operator = (path, data) => api('operator/jobs/' + path, { method: 'POST', access: 'operator', data });
    const claimed = (await operator('claim', { kinds: ['instagram_import'] })).job;
    oldLease = claimed.leaseToken;
    assert.equal(claimed.id, job.id);
    ({ source: savedSource } = await operator(job.id + '/source', {
      leaseToken: oldLease, externalId: 'RecoveryOnly1', url: 'https://www.instagram.com/p/RecoveryOnly1/',
      caption: 'Synthetic source', assetIds: []
    }));
    const stopped = await operator(job.id + '/fail', { leaseToken: oldLease, code: 'worker_interrupted' });
    assert.equal(stopped.job.status, 'partial');
    before = {};
    for (const key of ['readiness', 'publications', 'preview', 'sources', 'imports']) before[key] = await api(route + '/' + key);
    before.live = await api('storefront/' + shop.slug, { access: 'public' });
    assert.equal(before.live.storefront.products[0].title, 'Published dress');
    assert.equal(before.preview.storefront.products[0].title, 'Private seller correction');
  } finally {
    env.close();
  }
  const expectedDigest = await coldBackup(source, archive);
  await rename(source, join(root, 'disconnected-source'));
  const assets = await restore(archive, target, expectedDigest);
  assert.equal(assets.length, 2);
  await assert.rejects(restore(archive, target, expectedDigest), { code: 'EEXIST' });
  const recovered = await localRuntime(target);
  try {
    const api = client(recovered);
    const route = 'shops/' + shop.id;
    await api(route + '/preview', { access: 'public', expected: 401 });
    const signedIn = await api('auth/login', { method: 'POST', data: identity });
    assert.equal(signedIn.shop.id, shop.id);
    for (const key of ['readiness', 'publications', 'preview', 'sources', 'imports']) {
      assert.deepEqual(await api(route + '/' + key), before[key], key);
    }
    const live = () => api('storefront/' + shop.slug, { access: 'public' });
    assert.deepEqual(await live(), before.live);
    assert.deepEqual(await api('media/' + publicPhoto.id, { access: 'public' }), publicBytes);
    await api('media/' + privatePhoto.id, { access: 'public', expected: 404 });
    assert.deepEqual(await api('media/' + privatePhoto.id), privateBytes);
    const resumed = await api(route + '/imports/' + job.id + '/retry', { method: 'POST', data: {} });
    assert.equal(resumed.job.id, job.id);
    assert.equal(resumed.job.status, 'queued');
    const claimed = (await api('operator/jobs/claim', { method: 'POST', access: 'operator', data: { kinds: ['instagram_import'] } })).job;
    assert.equal(claimed.id, job.id);
    assert.notEqual(claimed.leaseToken, oldLease);
    const finish = { method: 'POST', access: 'operator' };
    const result = { saved: 1, usable: 0 };
    await api('operator/jobs/' + job.id + '/complete', { ...finish, expected: 409, data: { leaseToken: oldLease, result } });
    const completed = await api('operator/jobs/' + job.id + '/complete', { ...finish, data: { leaseToken: claimed.leaseToken, result } });
    assert.equal(completed.job.status, 'complete');
    const { sources } = await api(route + '/sources');
    assert.deepEqual(sources.map(source => source.id), [savedSource.id]);
    assert.deepEqual((await api(route + '/imports')).jobs.map(item => item.id), [job.id]);
    assert.deepEqual(await live(), before.live);
  } finally {
    recovered.close();
  }

  // Remove one private original from this disposable archive. A valid database
  // and the other readable photo alone must never pass the recovery gate.
  const asset = assets.find(row => row.id === privatePhoto.id);
  const object = join(archive, 'objects', asset.object_key);
  await unlink(object);
  const missingTarget = join(root, 'missing');
  await assert.rejects(restore(archive, missingTarget, expectedDigest), new RegExp('Recover original for asset ' + asset.id));
  assert.deepEqual(await readdir(missingTarget), []);
  const altered = Buffer.from(privateBytes);
  altered[altered.length - 1] ^= 1;
  await writeFile(object, altered);
  const corruptTarget = join(root, 'corrupt');
  await assert.rejects(restore(archive, corruptTarget, expectedDigest), new RegExp('Recover original for asset ' + asset.id));
  assert.deepEqual(await readdir(corruptTarget), []);
});
