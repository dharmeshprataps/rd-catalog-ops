import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture, secret} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {sourceMetadata, sourceProductIds} from '../server/source-links.mjs';
import {png} from './media-fixtures.mjs';

async function setup(t) {
  const f = await fixture(t);
  f.setTime(Date.now());
  const response = await f.signup(), cookie = f.cookies(response), identity = await response.json();
  const shopId = identity.shop.id;
  const api = (path, options = {}) => handleV2(f.request(path, options), f.env);
  const call = (path, options = {}) => api(`shops/${shopId}/${path}`, {cookie, ...options});
  const post = (path, data, options = {}) => call(path, {method: 'POST', data, ...options});
  const create = async (data = {}) => {
    const response = await post('products', {title: 'Saved seller garment', ...data});
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).product;
  };
  let serial = 100;
  const source = async (metadata = {}) => {
    const id = randomUUID(), externalId = 'SavedPost' + String(serial++), stamp = new Date().toISOString();
    const url = `https://www.instagram.com/reel/${externalId}/`;
    f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,caption,status,metadata_json,version,created_at,updated_at) VALUES(?,?,'instagram',?,?,'Saved original caption','captured',?,1,?,?)")
      .run(id, shopId, externalId, url, JSON.stringify({sourceVerification: 'post-permalink-article', ...metadata}), stamp, stamp);
    const asset = await putAsset(f.env, shopId, {bytes: png({colour: serial}), provenance: 'instagram_original', sourcePostId: id});
    f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,0)').run(id, asset.id);
    return {id, url, externalId, asset};
  };
  const sourceRow = id => f.db.prepare('SELECT * FROM v2_sources WHERE id=?').get(id);
  const sourceView = async id => (await (await call('sources')).json()).sources.find(source => source.id === id);
  const getProduct = async id => (await (await call('products/' + id)).json()).product;
  const attach = (source, product, extra = {}) => post(`sources/${source.id}/attach`, {
    productId: product.id, expectedVersion: product.version, expectedSourceVersion: sourceRow(source.id).version, ...extra,
  });
  const correct = (source, from, to, version = sourceRow(source.id).version, options = {}) => post(`sources/${source.id}/correct`, {
    fromProductId: from.id, toProductId: to?.id ?? null, expectedSourceVersion: version,
  }, options);
  const createFrom = (source, extra = {}) => post(`sources/${source.id}/product`, {title: 'Fresh source garment', ...extra});
  const tables = () => Object.fromEntries(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all()
    .map(({name}) => [name, f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
  const persistentProducts = () => Object.fromEntries(['v2_products', 'v2_product_media', 'v2_product_measurements', 'v2_assets', 'v2_source_assets', 'v2_collections', 'v2_collection_products', 'v2_publications', 'v2_publication_assets', 'v2_jobs', 'v2_captures']
    .map(name => [name, f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
  const draftVersion = () => f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(shopId).draft_version;
  const operator = (path, data) => api('operator/' + path, {method: 'POST', headers: {authorization: 'Bearer ' + secret}, data});
  return {...f, ...identity, shopId, cookie, api, call, post, create, source, sourceRow, sourceView, getProduct, attach, correct, createFrom, tables, persistentProducts, draftVersion, operator};
}

test('versioned link correction moves one association, preserves other links and never changes products or originals', async t => {
  const f = await setup(t), a = await f.create({title: 'First seller garment', description: 'Seller details', sizes: ['M']}), b = await f.create({title: 'Second seller garment'}), c = await f.create({title: 'Replacement garment'});
  const source = await f.source({sellerNote: {keep: 'unchanged'}}), unrelated = await f.source();
  assert.equal((await f.attach(source, a)).status, 200);
  assert.equal((await f.attach(source, b)).status, 200);
  assert.equal((await f.attach(unrelated, await f.getProduct(a.id))).status, 200);
  const version = f.sourceRow(source.id).version, draft = f.draftVersion(), products = f.persistentProducts(), other = f.sourceRow(unrelated.id);
  const response = await f.correct(source, a, c, version);
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await response.json(), {source: {id: source.id, version: version + 1, productIds: [b.id, c.id]}, reused: false});
  assert.equal(f.draftVersion(), draft + 1);
  assert.deepEqual(f.persistentProducts(), products);
  assert.deepEqual(f.sourceRow(unrelated.id), other);
  const stored = f.sourceRow(source.id), metadata = sourceMetadata(stored), view = await f.sourceView(source.id);
  assert.deepEqual(metadata.sellerNote, {keep: 'unchanged'});
  assert.equal(metadata.productLinksExplicit, true);
  assert.equal(stored.caption, 'Saved original caption');
  assert.deepEqual(view.productIds, [b.id, c.id]);
  assert.equal(view.version, version + 1);
  assert.equal(Number.isSafeInteger(view.version), true);
  assert.equal(f.objects.size, 2);
});

test('removing the legacy implicit source ID survives stale create and attach replay; fresh creation never overwrites its old product', async t => {
  const f = await setup(t), source = await f.source();
  const created = await f.createFrom(source);
  assert.equal(created.status, 200);
  const original = (await created.json()).product;
  assert.equal(original.id, source.id);
  const originalRow = f.db.prepare('SELECT * FROM v2_products WHERE id=?').get(original.id), version = f.sourceRow(source.id).version;
  const removed = await f.correct(source, original, null, version);
  assert.deepEqual(await removed.json(), {source: {id: source.id, version: version + 1, productIds: []}, reused: false});
  assert.deepEqual(sourceProductIds(f.sourceRow(source.id)), []);
  const state = f.tables();
  for (const payload of [{}, {expectedSourceVersion: version}]) {
    const response = await f.createFrom(source, payload);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'version_conflict');
    assert.deepEqual(f.tables(), state);
  }
  for (const extra of [{expectedSourceVersion: undefined}, {expectedSourceVersion: version}]) {
    const response = await f.attach(source, original, extra);
    assert.equal(response.status, 409);
    assert.deepEqual(f.tables(), state);
  }
  const replay = await f.correct(source, original, null, version);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).reused, true);
  assert.deepEqual(f.tables(), state);
  const fresh = await f.createFrom(source, {expectedSourceVersion: version + 1});
  assert.equal(fresh.status, 200, await fresh.clone().text());
  const product = (await fresh.json()).product;
  assert.notEqual(product.id, original.id);
  assert.equal(product.status, 'draft');
  assert.deepEqual(f.db.prepare('SELECT * FROM v2_products WHERE id=?').get(original.id), originalRow);
  assert.deepEqual((await f.sourceView(source.id)).productIds, [product.id]);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n, 2);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n, 0);
});

test('worker re-import and stale source Create/Open resolve the corrected product without restoring the implicit original', async t => {
  const f = await setup(t), source = await f.source(), original = (await (await f.createFrom(source)).json()).product;
  const target = await f.create({title: 'Seller-selected replacement', description: 'Keep this exactly'}), version = f.sourceRow(source.id).version;
  assert.equal((await f.correct(source, original, target, version)).status, 200);
  const products = f.db.prepare('SELECT * FROM v2_products ORDER BY id').all(), row = f.sourceRow(source.id);
  assert.equal((await f.post('imports', {profileUrl: 'https://www.instagram.com/synthetic_shop/', limit: 3, requestId: randomUUID()})).status, 201);
  const job = (await (await f.operator('jobs/claim', {kinds: ['instagram_import']})).json()).job;
  const imported = await f.operator(`jobs/${job.id}/source`, {leaseToken: job.leaseToken, externalId: source.externalId, url: source.url,
    caption: 'New worker capture', metadata: {sourceVerification: 'post-permalink-article'}, assetIds: [source.asset.id]});
  assert.equal(imported.status, 200, await imported.clone().text());
  assert.deepEqual(f.sourceRow(source.id), row);
  assert.deepEqual((await f.sourceView(source.id)).productIds, [target.id]);
  const open = await f.createFrom(source, {title: 'Do not replace saved title', expectedSourceVersion: version});
  assert.equal(open.status, 200);
  assert.equal((await open.json()).product.id, target.id);
  assert.deepEqual(f.db.prepare('SELECT * FROM v2_products ORDER BY id').all(), products);
  const before = f.tables();
  const safeAttachReplay = await f.attach(source, target, {expectedSourceVersion: version});
  assert.equal(safeAttachReplay.status, 200);
  assert.equal((await safeAttachReplay.json()).reused, true);
  assert.deepEqual(f.tables(), before);
});

test('exact correction retries have one mutation while competing stale decisions are rejected', async t => {
  const f = await setup(t), source = await f.source(), a = await f.create(), b = await f.create(), c = await f.create();
  await f.attach(source, a);
  const version = f.sourceRow(source.id).version, draft = f.draftVersion();
  const duplicates = await Promise.all([f.correct(source, a, b, version), f.correct(source, a, b, version)]);
  assert.deepEqual(duplicates.map(response => response.status), [200, 200]);
  assert.deepEqual((await Promise.all(duplicates.map(response => response.json()))).map(body => body.reused).sort(), [false, true]);
  assert.equal(f.sourceRow(source.id).version, version + 1);
  assert.equal(f.draftVersion(), draft + 1);
  const before = f.tables();
  for (const [from, to, staleVersion] of [[a, c, version], [b, c, version], [a, b, version + 1]]) {
    assert.equal((await f.correct(source, from, to, staleVersion)).status, 409);
    assert.deepEqual(f.tables(), before);
  }
  const nextVersion = f.sourceRow(source.id).version;
  const competitors = await Promise.all([f.correct(source, b, a, nextVersion), f.correct(source, b, c, nextVersion)]);
  assert.deepEqual(competitors.map(response => response.status).sort(), [200, 409]);
  assert.equal(f.sourceRow(source.id).version, nextVersion + 1);
  assert.equal(f.draftVersion(), draft + 2);
  assert.equal((await f.sourceView(source.id)).productIds.length, 1);
});

test('correction validates exact fields, current source links, same-shop targets, editor permission and tenant ownership', async t => {
  const f = await setup(t), source = await f.source(), a = await f.create(), b = await f.create();
  await f.attach(source, a);
  const otherResponse = await f.signup('foreign-correction@example.test'), otherCookie = f.cookies(otherResponse), other = await otherResponse.json();
  const foreignProduct = await f.api(`shops/${other.shop.id}/products`, {method: 'POST', cookie: otherCookie, data: {title: 'Foreign private product'}});
  const foreign = (await foreignProduct.json()).product;
  const version = f.sourceRow(source.id).version, valid = {fromProductId: a.id, toProductId: b.id, expectedSourceVersion: version}, before = f.tables();
  for (const data of [{...valid, unknown: true}, {...valid, fromProductId: 'bad'}, {...valid, toProductId: undefined}, {...valid, toProductId: a.id},
    {...valid, expectedSourceVersion: '2'}, {...valid, expectedSourceVersion: 0}, {...valid, expectedSourceVersion: undefined}]) {
    assert.equal((await f.post(`sources/${source.id}/correct`, data)).status, 400);
    assert.deepEqual(f.tables(), before);
  }
  assert.equal((await f.correct(source, a, foreign)).status, 404);
  assert.equal((await f.correct(source, b, a)).status, 409);
  assert.equal((await f.correct(source, a, b, version, {cookie: otherCookie})).status, 404);
  assert.deepEqual(f.tables(), before);
  f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shopId, f.user.id);
  const readOnly = f.tables();
  assert.equal((await f.correct(source, a, b)).status, 403);
  assert.deepEqual(f.tables(), readOnly);
  assert.deepEqual((await f.sourceView(source.id)).productIds, [a.id]);
  f.db.prepare("UPDATE v2_memberships SET role='editor' WHERE shop_id=? AND account_id=?").run(f.shopId, f.user.id);
  assert.equal((await f.correct(source, a, b)).status, 200);
});

for (const change of ['revoke', 'demote', 'source', 'shop', 'target', 'archived']) {
  test(`a ${change} change at the correction write fence prevents a partial link rewrite`, async t => {
    const f = await setup(t), source = await f.source(), a = await f.create(), b = await f.create();
    await f.attach(source, a);
    const original = f.sourceRow(source.id), draft = f.draftVersion(), batch = f.DB.batch;
    let fired = false;
    f.DB.batch = async statements => {
      if (!fired && statements.some(statement => statement.sql.includes('lastProductCorrection') || statement.sql.startsWith('UPDATE v2_shops SET draft_version'))) {
        fired = true;
        if (change === 'revoke') f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shopId, f.user.id);
        if (change === 'demote') f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shopId, f.user.id);
        if (change === 'source') f.db.prepare('UPDATE v2_sources SET version=version+1 WHERE id=?').run(source.id);
        if (change === 'shop') f.db.prepare('UPDATE v2_shops SET draft_version=draft_version+1 WHERE id=?').run(f.shopId);
        if (change === 'target') f.db.prepare('DELETE FROM v2_products WHERE id=?').run(b.id);
        if (change === 'archived') f.db.prepare("UPDATE v2_products SET status='archived',version=version+1 WHERE id=?").run(b.id);
      }
      return batch(statements);
    };
    const response = await f.correct(source, a, b);
    assert.equal(fired, true);
    assert.equal(response.status, change === 'revoke' ? 404 : change === 'demote' ? 403 : 409, await response.clone().text());
    const current = f.sourceRow(source.id);
    assert.equal(current.metadata_json, original.metadata_json);
    assert.equal(current.version, original.version + (change === 'source' ? 1 : 0));
    assert.equal(f.draftVersion(), draft + (change === 'shop' ? 1 : 0));
  });
}

test('an already prepared attachment cannot race a correction and restore the removed association', async t => {
  const f = await setup(t), source = await f.source(), a = await f.create(), b = await f.create(), c = await f.create();
  await f.attach(source, a);
  const sourceVersion = f.sourceRow(source.id).version, product = await f.getProduct(c.id), batch = f.DB.batch;
  let raced = false;
  f.DB.batch = async statements => {
    if (!raced && statements[0]?.sql.startsWith('UPDATE v2_shops SET draft_version')) {
      raced = true;
      const response = await f.correct(source, a, b, sourceVersion);
      assert.equal(response.status, 200, await response.clone().text());
    }
    return batch(statements);
  };
  const response = await f.attach(source, c, {expectedSourceVersion: sourceVersion});
  assert.equal(response.status, 409);
  assert.equal(raced, true);
  assert.deepEqual((await f.sourceView(source.id)).productIds, [b.id]);
  assert.deepEqual(await f.getProduct(c.id), product);
});

test('archived destinations are rejected, while removing an archived source association preserves both products', async t => {
  const f = await setup(t), source = await f.source(), a = await f.create(), b = await f.create({status: 'archived'});
  await f.attach(source, a);
  const before = f.tables();
  const archived = await f.correct(source, a, b);
  assert.equal(archived.status, 400);
  assert.equal((await archived.json()).error.code, 'archived_product');
  assert.deepEqual(f.tables(), before);
  f.db.prepare("UPDATE v2_products SET status='archived',version=version+1 WHERE id=?").run(a.id);
  const products = f.persistentProducts();
  const removed = await f.correct(source, a, null);
  assert.equal(removed.status, 200);
  assert.deepEqual((await removed.json()).source.productIds, []);
  assert.deepEqual(f.persistentProducts(), products);
});

test('moving to a product already linked to the source merges only that relationship without duplicating it', async t => {
  const f = await setup(t), source = await f.source(), a = await f.create(), b = await f.create();
  await f.attach(source, a);
  await f.attach(source, b);
  const products = f.persistentProducts();
  const response = await f.correct(source, a, b);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).source.productIds, [b.id]);
  assert.deepEqual(f.persistentProducts(), products);
});

test('fresh source creation after explicit detach obeys the existing per-shop product cap without modifying the old product', async t => {
  const f = await setup(t), source = await f.source(), original = (await (await f.createFrom(source)).json()).product;
  await f.correct(source, original, null);
  const insert = f.db.prepare('INSERT INTO v2_products(id,shop_id,title,created_at,updated_at) VALUES(?,?,?,?,?)'), stamp = new Date().toISOString();
  for (let index = 1; index < 500; index++) insert.run(randomUUID(), f.shopId, 'Synthetic bounded product ' + index, stamp, stamp);
  const before = f.tables();
  const response = await f.createFrom(source, {expectedSourceVersion: f.sourceRow(source.id).version});
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error.code, 'product_limit');
  assert.deepEqual(f.tables(), before);
  assert.deepEqual((await f.sourceView(source.id)).productIds, []);
});

test('the atomic source-create fence enforces the cap even when another write takes the final product slot', async t => {
  const f = await setup(t), source = await f.source(), insert = f.db.prepare('INSERT INTO v2_products(id,shop_id,title,created_at,updated_at) VALUES(?,?,?,?,?)'), stamp = new Date().toISOString();
  for (let index = 0; index < 499; index++) insert.run(randomUUID(), f.shopId, 'Synthetic bounded product ' + index, stamp, stamp);
  const row = f.sourceRow(source.id), draft = f.draftVersion(), batch = f.DB.batch;
  let raced = false;
  f.DB.batch = async statements => {
    if (!raced && statements.some(statement => statement.sql.startsWith('INSERT INTO v2_products'))) {
      raced = true;
      insert.run(randomUUID(), f.shopId, 'Final concurrent product', stamp, stamp);
    }
    return batch(statements);
  };
  const response = await f.createFrom(source, {expectedSourceVersion: 1});
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error.code, 'product_limit');
  assert.equal(raced, true);
  assert.deepEqual(f.sourceRow(source.id), row);
  assert.equal(f.draftVersion(), draft);
  assert.equal(f.db.prepare('SELECT id FROM v2_products WHERE id=?').get(source.id), undefined);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n, 500);
});

test('a stale initial source create cannot recreate an implicit product after another editor attaches and removes its link', async t => {
  const f = await setup(t), source = await f.source(), a = await f.create(), batch = f.DB.batch;
  let raced = false;
  f.DB.batch = async statements => {
    if (!raced && statements.some(statement => statement.sql.startsWith('INSERT INTO v2_products'))) {
      raced = true;
      assert.equal((await f.attach(source, a)).status, 200);
      assert.equal((await f.correct(source, a, null)).status, 200);
    }
    return batch(statements);
  };
  const response = await f.createFrom(source, {expectedSourceVersion: 1});
  assert.equal(response.status, 409, await response.clone().text());
  assert.equal(raced, true);
  assert.deepEqual((await f.sourceView(source.id)).productIds, []);
  assert.equal(f.db.prepare('SELECT id FROM v2_products WHERE id=?').get(source.id), undefined);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n, 1);
});
