import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture, origin} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {shopSlug} from '../server/auth.mjs';
import {handleStorefront, publishedStorefrontRow} from '../server/storefront.mjs';
import {publishedEntry} from '../server/catalogue-entry.mjs';
import {migrateOwner} from '../migrations/from-v1.mjs';
import {putAsset} from '../server/media.mjs';
import {png} from './media-fixtures.mjs';

const accepted = ['abc', 'shop--name', 'a'.repeat(60), 'b'.repeat(61), 'saved--' + 'c'.repeat(57)];
const rejected = ['', 'ab', 'a'.repeat(65), '-shop', 'shop-', 'UPPERCASE', 'shop_name', 'shop.name', 'shop name', 'shop/name', 'shop%2fname', 'shop?private=1', 'shop#product', 'shop\\name', 'shop\n', 'shop\r', 'shop\0', 'शॉप', 'ｓｈｏｐ'];

async function setup(t, slug = 'address-test-shop') {
  const f = await fixture(t);
  f.setTime(Date.now());
  const response = await f.signup('address-owner@example.test', {slug}), cookie = f.cookies(response), identity = await response.json();
  assert.equal(response.status, 201, JSON.stringify(identity));
  const api = (path, options = {}) => handleV2(f.request(path, options), f.env);
  const seller = (path = '', options = {}) => api(`shops/${identity.shop.id}${path ? '/' + path : ''}`, {cookie, ...options});
  const version = () => f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(identity.shop.id).draft_version;
  const patch = data => seller('', {method: 'PATCH', data: {expectedVersion: version(), ...data}});
  const publish = () => seller('publish', {method: 'POST', data: {expectedVersion: version()}});
  const snapshot = () => Object.fromEntries(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all()
    .map(({name}) => [name, f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
  const ready = async () => {
    assert.equal((await patch({whatsappNumber: '919876543210'})).status, 200);
    const asset = await putAsset(f.env, identity.shop.id, {bytes: png(), provenance: 'seller_upload'});
    const productResponse = await seller('products', {method: 'POST', data: {title: 'Published dress', status: 'active', media: [{assetId: asset.id}], coverAssetId: asset.id}});
    assert.equal(productResponse.status, 201, await productResponse.clone().text());
    const product = (await productResponse.json()).product;
    assert.equal((await publish()).status, 200);
    return product;
  };
  return {...f, ...identity, api, cookie, seller, version, patch, publish, snapshot, ready};
}

test('signup and additional-shop creation accept the same min/max lengths and saved inner consecutive hyphens', async t => {
  for (const slug of accepted) await t.test(`length ${slug.length}: ${slug.slice(0, 12)}`, async t => {
    assert.equal(shopSlug(slug), slug);
    const f = await setup(t, slug);
    assert.equal(f.shop.slug, slug);
    const secondSlug = 'x' + slug.slice(1), response = await f.api('shops', {method: 'POST', cookie: f.cookie, data: {name: 'Additional shop', slug: secondSlug}});
    assert.equal(response.status, 201, await response.clone().text());
    const second = (await response.json()).shop;
    assert.equal(second.slug, secondSlug);
    assert.notEqual(second.id, f.shop.id);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_memberships WHERE account_id=?').get(f.user.id).n, 2);
    const session = await f.api('session?shopSlug=' + encodeURIComponent(secondSlug), {cookie: f.cookie});
    assert.equal((await session.json()).shop.id, second.id);
  });
});

test('invalid addresses cannot create shops or change saved settings, while existing trimming semantics stay intact', async t => {
  const f = await setup(t), before = f.snapshot();
  for (const slug of rejected) {
    assert.throws(() => shopSlug(slug), error => error.status === 400 && error.code === 'invalid_slug');
    const created = await f.api('shops', {method: 'POST', cookie: f.cookie, data: {name: 'Must not create', slug}});
    assert.equal(created.status, 400, slug);
    assert.deepEqual(f.snapshot(), before);
    // Settings historically trim surrounding whitespace but never accept a path separator,
    // upper-case letter, unsupported length or an internal control character.
    if (!['shop\n', 'shop\r'].includes(slug)) {
      assert.equal((await f.patch({slug})).status, 400, slug);
      assert.deepEqual(f.snapshot(), before);
    }
  }
  for (const value of [null, 123, {}, ['shop']]) assert.throws(() => shopSlug(value), error => error.status === 400);
  const trimmed = await f.patch({slug: '  edited--shop  '});
  assert.equal(trimmed.status, 200);
  assert.equal((await trimmed.json()).shop.slug, 'edited--shop');
  const newlineInside = await f.patch({slug: 'edited\nshop'});
  assert.equal(newlineInside.status, 400);
});

test('invalid signup addresses create no account, shop, membership, session or theme', async t => {
  for (const slug of ['ab', 'a'.repeat(65), 'shop\n', 'shop/name']) await t.test(JSON.stringify(slug), async t => {
    const f = await fixture(t), response = await f.signup('invalid-address@example.test', {slug});
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'invalid_slug');
    assert.equal(response.headers.getSetCookie().length, 0);
    for (const table of ['accounts', 'shops', 'memberships', 'sessions', 'themes'])
      assert.equal(f.db.prepare(`SELECT COUNT(*) n FROM v2_${table}`).get().n, 0, table);
  });
});

test('a 64-character saved address works through settings, publication, bound entry and metrics without rewriting snapshots or IDs', async t => {
  const f = await setup(t), slug = 'saved--' + 's'.repeat(57), originalId = f.shop.id;
  assert.equal(slug.length, 64);
  assert.equal((await f.patch({slug, name: 'Published shop name'})).status, 200);
  const product = await f.ready(), publication = f.db.prepare('SELECT * FROM v2_publications WHERE shop_id=?').get(originalId);
  const stored = JSON.parse(publication.snapshot_json);
  assert.equal(stored.shop.id, originalId);
  assert.equal(stored.shop.slug, slug);
  assert.equal(stored.shop.url, '/v2/s/' + slug);
  const entry = await publishedEntry(f.env, originalId);
  assert.equal(entry.status, 302);
  assert.equal(entry.headers.get('location'), '/v2/s/' + slug);
  assert.equal((await f.api('storefront/' + slug)).status, 200);
  assert.equal((await f.api('storefront/' + slug, {method: 'HEAD'})).status, 200);
  const event = await f.api(`storefront/${slug}/events`, {method: 'POST', data: {type: 'product_view', productId: product.id}});
  assert.equal(event.status, 200);
  assert.equal((await event.json()).recorded, true);
  const metric = f.db.prepare('SELECT shop_id,product_id,publication_id FROM v2_metric_events').get();
  assert.deepEqual({...metric}, {shop_id: originalId, product_id: product.id, publication_id: publication.id});
  assert.equal((await f.patch({slug, name: 'Private changed name'})).status, 200);
  assert.equal((await f.patch({slug: 'different--saved-shop'})).status, 409);
  const live = (await (await f.api('storefront/' + slug)).json()).storefront;
  assert.equal(live.shop.name, 'Published shop name');
  assert.equal(live.shop.slug, slug);
  assert.deepEqual(f.db.prepare('SELECT * FROM v2_publications WHERE id=?').get(publication.id), publication);
  assert.equal(f.db.prepare('SELECT id FROM v2_shops WHERE slug=?').get(slug).id, originalId);
  const logo = await putAsset(f.env, originalId, {bytes: png({width: 48, height: 48, colour: 70}), provenance: 'seller_upload'});
  assert.equal((await f.patch({name: 'Published refreshed brand', logoAssetId: logo.id})).status, 200);
  assert.equal((await f.publish()).status, 200);
  const refreshed = (await (await f.api('storefront/' + slug)).json()).storefront;
  assert.equal(refreshed.shop.name, 'Published refreshed brand');
  assert.equal(refreshed.shop.logo.id, logo.id);
  assert.equal(refreshed.shop.id, originalId);
  assert.equal(refreshed.shop.slug, slug);
  assert.equal(refreshed.shop.url, '/v2/s/' + slug);
  assert.deepEqual(refreshed.products.map(value => value.id), [product.id]);
  assert.equal((await publishedEntry(f.env, originalId)).headers.get('location'), '/v2/s/' + slug);
  assert.deepEqual(f.db.prepare('SELECT * FROM v2_publications WHERE id=?').get(publication.id), publication);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications WHERE shop_id=?').get(originalId).n, 2);
});

test('two published shops differing only by an inner doubled hyphen resolve exactly and never guess a nearby address', async t => {
  const f = await setup(t, 'silk-shop'), originalProduct = await f.ready();
  const created = await f.api('shops', {method: 'POST', cookie: f.cookie, data: {name: 'Doubled hyphen boutique', slug: 'silk--shop'}});
  assert.equal(created.status, 201);
  const other = (await created.json()).shop, otherApi = (tail, options = {}) => f.api(`shops/${other.id}${tail ? '/' + tail : ''}`, {cookie: f.cookie, ...options});
  const version = () => f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(other.id).draft_version;
  assert.equal((await otherApi('', {method: 'PATCH', data: {expectedVersion: version(), whatsappNumber: '919876543211'}})).status, 200);
  const asset = await putAsset(f.env, other.id, {bytes: png({colour: 90}), provenance: 'seller_upload'});
  const productResponse = await otherApi('products', {method: 'POST', data: {title: 'Doubled hyphen dress', status: 'active', media: [{assetId: asset.id}], coverAssetId: asset.id}});
  assert.equal(productResponse.status, 201);
  const product = (await productResponse.json()).product;
  assert.equal((await otherApi('publish', {method: 'POST', data: {expectedVersion: version()}})).status, 200);
  const one = (await (await f.api('storefront/silk-shop')).json()).storefront, two = (await (await f.api('storefront/silk--shop')).json()).storefront;
  assert.equal(one.shop.id, f.shop.id);
  assert.equal(one.shop.slug, 'silk-shop');
  assert.deepEqual(one.products.map(value => value.id), [originalProduct.id]);
  assert.equal(two.shop.id, other.id);
  assert.equal(two.shop.slug, 'silk--shop');
  assert.deepEqual(two.products.map(value => value.id), [product.id]);
  assert.equal(two.products[0].title, 'Doubled hyphen dress');
  const before = f.snapshot();
  assert.equal((await f.api('storefront/silk---shop')).status, 404);
  assert.deepEqual(f.snapshot(), before);
  assert.equal((await publishedEntry(f.env, other.id)).headers.get('location'), '/v2/s/silk--shop');
});

test('explicit direct-shop sessions select assigned long addresses beyond the switcher cap; misses never select another shop', async t => {
  const f = await setup(t), addShop = f.db.prepare('INSERT INTO v2_shops(id,slug,name,created_at,updated_at) VALUES(?,?,?,?,?)'), assign = f.db.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'viewer',?)"), stamp = '2099-01-01T00:00:00Z';
  for (let index = 0; index < 100; index++) {
    const id = randomUUID(), slug = 'assigned-' + String(index).padStart(3, '0');
    addShop.run(id, slug, slug, stamp, stamp);
    assign.run(id, f.user.id, stamp);
  }
  const selectedId = randomUUID(), slug = 'direct--' + 'x'.repeat(56);
  addShop.run(selectedId, slug, 'Long assigned shop', '2099-02-01T00:00:00Z', stamp);
  assign.run(selectedId, f.user.id, stamp);
  const base = (await (await f.api('session', {cookie: f.cookie})).json());
  assert.equal(base.shop.id, f.shop.id);
  assert.equal(base.shops.length, 100);
  assert.equal(base.shops.some(shop => shop.id === selectedId), false);
  const selected = await (await f.api('session?shopSlug=' + slug, {cookie: f.cookie})).json();
  assert.equal(selected.shop.id, selectedId);
  assert.equal(selected.shop.slug, slug);
  assert.equal(selected.shop.membershipRole, 'viewer');
  assert.equal(selected.shops.length, 100);
  const foreignId = randomUUID();
  addShop.run(foreignId, 'foreign--shop', 'Foreign private shop', stamp, stamp);
  for (const requested of ['foreign--shop', 'unknown--shop', '', 'ab', 'a'.repeat(65), 'direct\n', 'shop/path']) {
    const response = await f.api('session?shopSlug=' + encodeURIComponent(requested), {cookie: f.cookie});
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.shop, null, requested);
    assert.deepEqual(result.shops, base.shops);
    assert.deepEqual(result.user, base.user);
    assert.equal(result.shops.some(shop => shop.id === foreignId), false);
  }
  f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(selectedId, f.user.id);
  const revoked = await (await f.api('session?shopSlug=' + slug, {cookie: f.cookie})).json();
  assert.equal(revoked.shop, null);
  assert.equal(revoked.shops.some(shop => shop.id === selectedId), false);
  assert.equal((await (await f.api('session', {cookie: f.cookie})).json()).shop.id, f.shop.id);
});

test('operator migration accepts the shared 64-character and consecutive-hyphen contract and keeps exact account identity on replay', async t => {
  const f = await fixture(t), accountId = randomUUID(), email = 'retained-address@example.test', hash = 'pbkdf2-sha256:100000:' + 'ab'.repeat(16) + ':' + '0'.repeat(64);
  f.db.exec('CREATE TABLE seller_accounts(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL,password_hash TEXT NOT NULL,created_at INTEGER NOT NULL)');
  f.db.prepare('INSERT INTO seller_accounts VALUES(?,?,?,?,?)').run('password:' + accountId, email, 'Retained owner', hash, f.now());
  const slug = 'legacy--' + 'z'.repeat(56), data = {legacyAccountId: 'password:' + accountId, email, shopName: 'Retained shop', slug, requestId: randomUUID()};
  for (const invalid of ['ab', 'a'.repeat(65), 'legacy/name', '-legacy', 'LEGACY']) {
    await assert.rejects(migrateOwner(f.env, {...data, slug: invalid}), error => error.status === 400);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_accounts').get().n, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_shops').get().n, 0);
  }
  const result = await migrateOwner(f.env, {...data, slug: ' ' + slug + ' '});
  assert.equal(result.shop.slug, slug);
  assert.equal(result.accountId, accountId);
  assert.equal(f.db.prepare('SELECT password_hash FROM v2_accounts WHERE id=?').get(accountId).password_hash, hash);
  assert.deepEqual(await migrateOwner(f.env, data), result);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_shops').get().n, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_events').get().n, 1);
});

test('malformed public addresses and nested routes are rejected before any metric side effect', async t => {
  const f = await setup(t);
  await f.ready();
  const before = f.snapshot();
  for (const slug of rejected.filter(Boolean)) {
    const path = 'storefront/' + encodeURIComponent(slug);
    assert.equal((await f.api(path)).status, 404, slug);
    assert.equal((await f.api(path + '/events', {method: 'POST', data: {type: 'page_view'}})).status, 404, slug);
  }
  for (const path of ['storefront', 'storefront/shop/another', 'storefront/shop/events/again']) {
    assert.equal((await f.api(path)).status, 404);
    assert.equal((await f.api(path, {method: 'POST', data: {type: 'page_view'}})).status, 404);
  }
  assert.deepEqual(f.snapshot(), before);
  const noLookup = {DB: {prepare() { throw Error('Invalid address must not reach a lookup.'); }}};
  for (const slug of rejected) {
    assert.equal(await publishedStorefrontRow(noLookup, slug), null);
    await assert.rejects(handleStorefront(new Request(origin + '/api/v2/storefront/invalid'), noLookup, slug), error => error.status === 404);
  }
});

test('public content, root entry and metrics reject a revision belonging to another shop or a missing publication', async t => {
  const f = await setup(t);
  await f.ready();
  const published = f.db.prepare('SELECT * FROM v2_publications WHERE shop_id=?').get(f.shop.id);
  const other = await f.api('shops', {method: 'POST', cookie: f.cookie, data: {name: 'Other saved shop', slug: 'other--shop'}});
  const shop = (await other.json()).shop;
  for (const revision of [published.id, randomUUID()]) {
    f.db.prepare('UPDATE v2_shops SET published_revision_id=? WHERE id=?').run(revision, shop.id);
    const before = f.snapshot();
    assert.equal((await f.api('storefront/' + shop.slug)).status, 404);
    assert.equal((await f.api(`storefront/${shop.slug}/events`, {method: 'POST', data: {type: 'page_view'}})).status, 404);
    assert.equal(await publishedEntry(f.env, shop.id), null);
    assert.deepEqual(f.snapshot(), before);
  }
});
