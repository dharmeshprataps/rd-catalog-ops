import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {png} from './media-fixtures.mjs';

async function setup(t) {
  const f = await fixture(t);
  f.setTime(Date.now());
  const response = await f.signup('collection-owner@example.test', {slug: 'published--collections'}), cookie = f.cookies(response), identity = await response.json();
  const api = (path, options = {}) => handleV2(f.request(path, options), f.env);
  const call = (path = '', options = {}) => api(`shops/${identity.shop.id}${path ? '/' + path : ''}`, {cookie, ...options});
  const post = (path, data) => call(path, {method: 'POST', data});
  const version = () => f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(identity.shop.id).draft_version;
  assert.equal((await call('', {method: 'PATCH', data: {expectedVersion: version(), whatsappNumber: '919876543210'}})).status, 200);
  let colour = 10;
  const photo = (shopId = identity.shop.id) => putAsset(f.env, shopId, {bytes: png({colour: colour++}), provenance: 'seller_upload'});
  const product = async (data = {}) => {
    const asset = await photo(), response = await post('products', {title: 'Public collection dress', status: 'active', media: [{assetId: asset.id}], coverAssetId: asset.id, ...data});
    assert.equal(response.status, 201, await response.clone().text());
    return {...(await response.json()).product, asset};
  };
  const collection = async (data = {}) => {
    const response = await post('collections', {name: 'Published edit', slug: 'edit-' + String(colour++), productIds: [], ...data});
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).collection;
  };
  const collections = async () => (await (await call('collections')).json()).collections;
  const editCollection = async (item, data) => {
    const current = (await collections()).find(value => value.id === item.id);
    const response = await call('collections/' + item.id, {method: 'PATCH', data: {expectedVersion: current.version, ...data}});
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).collection;
  };
  const editProduct = async (item, data) => {
    const current = (await (await call('products/' + item.id)).json()).product;
    const response = await call('products/' + item.id, {method: 'PATCH', data: {expectedVersion: current.version, ...data}});
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).product;
  };
  const publish = async () => {
    const response = await post('publish', {expectedVersion: version()});
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).publication;
  };
  const live = async () => {
    const response = await api('storefront/' + identity.shop.slug);
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).storefront;
  };
  const publication = id => f.db.prepare('SELECT * FROM v2_publications WHERE id=?').get(id);
  const restore = id => post('publications/rollback', {publicationId: id, expectedVersion: version()});
  const state = () => Object.fromEntries(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all()
    .map(({name}) => [name, f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
  return {...f, ...identity, cookie, api, call, post, version, photo, product, collection, collections, editCollection, editProduct, publish, live, publication, restore, state};
}

test('published collection membership uses only active same-shop snapshot products and never exposes private or foreign links and covers', async t => {
  const f = await setup(t), a = await f.product({title: 'First public dress'}), b = await f.product({title: 'Private draft dress', status: 'draft'}), c = await f.product({title: 'Archived private dress', status: 'archived'}), d = await f.product({title: 'Second public dress'});
  const mixed = await f.collection({name: 'Public curated order', productIds: [d.id, b.id, a.id, c.id], coverAssetId: a.asset.id});
  const draftOnly = await f.collection({name: 'Private draft-only edit', productIds: [b.id]}), archivedOnly = await f.collection({name: 'Archived-only edit', productIds: [c.id]}), empty = await f.collection({name: 'Empty saved edit'});
  const otherResponse = await f.signup('collection-foreign@example.test'), otherCookie = f.cookies(otherResponse), other = await otherResponse.json(), foreignPhoto = await f.photo(other.shop.id);
  const foreignResponse = await f.api(`shops/${other.shop.id}/products`, {method: 'POST', cookie: otherCookie, data: {title: 'Foreign private dress', media: [{assetId: foreignPhoto.id}], coverAssetId: foreignPhoto.id}});
  const foreign = (await foreignResponse.json()).product, before = f.state();
  assert.equal((await f.post('collections', {name: 'No foreign product', slug: 'foreign-product', productIds: [foreign.id]})).status, 400);
  assert.equal((await f.post('collections', {name: 'No foreign cover', slug: 'foreign-cover', productIds: [a.id], coverAssetId: foreignPhoto.id})).status, 400);
  assert.deepEqual(f.state(), before);
  // A legacy relationship without a shop-ownership constraint must still be filtered.
  f.db.prepare('INSERT INTO v2_collection_products(collection_id,product_id,position) VALUES(?,?,99)').run(mixed.id, foreign.id);
  await f.publish();
  const live = await f.live(), entry = live.collections.find(value => value.id === mixed.id);
  assert.deepEqual(entry.productIds, [d.id, a.id]);
  assert.equal(entry.cover.id, a.asset.id);
  assert.equal(entry.cover.url, '/api/v2/media/' + a.asset.id);
  assert.equal((await f.api('media/' + a.asset.id)).status, 200);
  for (const id of [draftOnly.id, archivedOnly.id, empty.id]) assert.equal(live.collections.some(value => value.id === id), false);
  for (const title of ['Private draft dress', 'Archived private dress', 'Foreign private dress', 'Private draft-only edit', 'Archived-only edit', 'Empty saved edit']) assert.equal(JSON.stringify(live).includes(title), false, title);
  for (const asset of [b.asset, c.asset, foreignPhoto]) assert.equal((await f.api('media/' + asset.id)).status, 404);
});

test('collection rename, slug and order edits stay private until publish; IDs and older links survive rollback without borrowing draft state', async t => {
  const f = await setup(t), a = await f.product({title: 'Live first dress'}), b = await f.product({title: 'Live second dress'}), original = await f.collection({name: 'Live bridal edit', slug: 'live-bridal-edit', productIds: [a.id, b.id]});
  const first = await f.publish(), firstStored = f.publication(first.id);
  const changed = await f.editCollection(original, {name: 'New saved collection name', slug: 'changed-saved-address', sortOrder: 8, productIds: [b.id, a.id]});
  await f.editProduct(a, {status: 'archived', title: 'Private archived title'});
  const draftOnly = await f.collection({name: 'New saved collection', productIds: [b.id]});
  let live = await f.live();
  assert.equal(changed.id, original.id);
  assert.equal(live.collections[0].id, original.id);
  assert.equal(live.collections[0].name, 'Live bridal edit');
  assert.equal(live.collections[0].slug, 'live-bridal-edit');
  assert.deepEqual(live.collections[0].productIds, [a.id, b.id]);
  assert.equal(live.collections.some(value => value.id === draftOnly.id), false);
  assert.equal(live.products.find(value => value.id === a.id).title, 'Live first dress');
  const second = await f.publish(), secondStored = f.publication(second.id);
  live = await f.live();
  const publishedChange = live.collections.find(value => value.id === original.id);
  assert.equal(publishedChange.name, changed.name);
  assert.equal(publishedChange.slug, changed.slug);
  assert.deepEqual(publishedChange.productIds, [b.id]);
  assert.equal(live.products.some(value => value.id === a.id), false);
  const restored = await f.restore(first.id);
  assert.equal(restored.status, 200, await restored.clone().text());
  live = await f.live();
  assert.deepEqual(live.collections.map(value => value.id), [original.id]);
  assert.equal(live.collections[0].name, 'Live bridal edit');
  assert.deepEqual(live.collections[0].productIds, [a.id, b.id]);
  assert.equal(live.products.find(value => value.id === a.id).title, 'Live first dress');
  const privateCollection = (await f.collections()).find(value => value.id === original.id);
  assert.equal(privateCollection.name, changed.name);
  assert.equal(privateCollection.version, changed.version);
  assert.deepEqual(privateCollection.productIds, [b.id, a.id]);
  assert.deepEqual(f.publication(first.id), firstStored);
  assert.deepEqual(f.publication(second.id), secondStored);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n, 2);
});

test('removed, empty and newly archived-only collections leave the next public projection; rollback restores exact saved UUIDs', async t => {
  const f = await setup(t), a = await f.product(), b = await f.product({title: 'Still public dress'}), removed = await f.collection({name: 'Removed edit', productIds: [a.id]}), emptied = await f.collection({name: 'Empty after edit', productIds: [a.id]}), archived = await f.collection({name: 'Archived product edit', productIds: [a.id]}), remaining = await f.collection({name: 'Remaining public edit', productIds: [b.id]});
  const first = await f.publish(), firstStored = f.publication(first.id);
  assert.equal((await f.call('collections/' + removed.id + '?expectedVersion=' + removed.version, {method: 'DELETE'})).status, 200);
  await f.editCollection(emptied, {productIds: []});
  await f.editProduct(a, {status: 'archived'});
  assert.equal((await f.live()).collections.length, 4, 'Unpublished removals do not change current links.');
  await f.publish();
  assert.deepEqual((await f.live()).collections.map(value => value.id), [remaining.id]);
  assert.equal((await f.collections()).some(value => value.id === removed.id), false);
  assert.deepEqual((await f.collections()).find(value => value.id === archived.id).productIds, [a.id]);
  assert.equal((await f.restore(first.id)).status, 200);
  assert.deepEqual(new Set((await f.live()).collections.map(value => value.id)), new Set([removed.id, emptied.id, archived.id, remaining.id]));
  assert.equal((await f.collections()).some(value => value.id === removed.id), false, 'Rollback never recreates private collection records.');
  assert.deepEqual(f.publication(first.id), firstStored);
});

test('withdrawn collection covers clear both public references immediately while an established product link remains available', async t => {
  const f = await setup(t), product = await f.product(), cover = await f.photo(), collection = await f.collection({productIds: [product.id], coverAssetId: cover.id}), first = await f.publish(), stored = f.publication(first.id);
  f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(cover.id);
  let live = await f.live(), entry = live.collections.find(value => value.id === collection.id);
  assert.equal(entry.cover, null);
  assert.equal(entry.coverAssetId, null);
  assert.deepEqual(entry.productIds, [product.id]);
  assert.equal((await f.api('media/' + cover.id)).status, 404);
  f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(product.asset.id);
  live = await f.live();
  assert.equal(live.products.find(value => value.id === product.id).coverAssetId, null);
  assert.deepEqual(live.products.find(value => value.id === product.id).media, []);
  assert.deepEqual(live.collections.find(value => value.id === collection.id).productIds, [product.id]);
  const before = f.state(), rollback = await f.restore(first.id);
  assert.equal(rollback.status, 409);
  assert.equal((await rollback.json()).error.code, 'media_changed');
  assert.deepEqual(f.state(), before);
  assert.deepEqual(f.publication(first.id), stored);
});

test('historical collection projection binds nested cover URI and ID to the exact ready same-shop publication asset', async t => {
  const f = await setup(t), product = await f.product(), cover = await f.photo(), collection = await f.collection({productIds: [product.id], coverAssetId: cover.id}), first = await f.publish();
  const stored = f.publication(first.id), snapshot = JSON.parse(stored.snapshot_json), entry = snapshot.collections.find(value => value.id === collection.id);
  entry.cover.url = 'https://elsewhere.invalid/private-customer-photo.jpg';
  entry.productIds.push('00000000-0000-4000-8000-000000000001');
  snapshot.collections.push({...entry, id: '00000000-0000-4000-8000-000000000002', name: 'Historical empty edit', productIds: ['00000000-0000-4000-8000-000000000003']});
  f.db.prepare('UPDATE v2_publications SET snapshot_json=? WHERE id=?').run(JSON.stringify(snapshot), first.id);
  const historical = f.publication(first.id), before = f.state();
  let live = await f.live(), projected = live.collections.find(value => value.id === collection.id);
  assert.equal(projected.cover.url, '/api/v2/media/' + cover.id);
  assert.deepEqual(projected.productIds, [product.id]);
  assert.equal(live.collections.some(value => value.name === 'Historical empty edit'), false);
  assert.equal(JSON.stringify(live).includes('private-customer-photo'), false);
  assert.deepEqual(f.state(), before);
  entry.cover.id = product.asset.id;
  f.db.prepare('UPDATE v2_publications SET snapshot_json=? WHERE id=?').run(JSON.stringify(snapshot), first.id);
  projected = (await f.live()).collections.find(value => value.id === collection.id);
  assert.equal(projected.cover, null);
  assert.equal(projected.coverAssetId, null);
  // Even an otherwise ready asset must retain this publication's explicit access grant.
  f.db.prepare('UPDATE v2_publications SET snapshot_json=? WHERE id=?').run(historical.snapshot_json, first.id);
  f.db.prepare('DELETE FROM v2_publication_assets WHERE publication_id=? AND asset_id=?').run(first.id, cover.id);
  projected = (await f.live()).collections.find(value => value.id === collection.id);
  assert.equal(projected.cover, null);
  assert.equal(projected.coverAssetId, null);
  assert.equal((await f.api('media/' + cover.id)).status, 404);
});

test('foreign covers in a historical snapshot remain invisible even if an invalid publication grant exists', async t => {
  const f = await setup(t), product = await f.product(), collection = await f.collection({productIds: [product.id]}), first = await f.publish();
  const other = await (await f.signup('foreign-historical-cover@example.test')).json(), foreign = await f.photo(other.shop.id), stored = f.publication(first.id), snapshot = JSON.parse(stored.snapshot_json), entry = snapshot.collections.find(value => value.id === collection.id);
  entry.coverAssetId = foreign.id;
  entry.cover = foreign;
  f.db.prepare('UPDATE v2_publications SET snapshot_json=? WHERE id=?').run(JSON.stringify(snapshot), first.id);
  f.db.prepare('INSERT INTO v2_publication_assets(publication_id,asset_id) VALUES(?,?)').run(first.id, foreign.id);
  const before = f.state(), projected = (await f.live()).collections.find(value => value.id === collection.id);
  assert.equal(projected.cover, null);
  assert.equal(projected.coverAssetId, null);
  assert.equal(JSON.stringify(projected).includes(foreign.id), false);
  assert.equal((await f.api('media/' + foreign.id)).status, 404);
  assert.equal((await f.api('media/' + product.asset.id)).status, 200);
  assert.deepEqual(f.state(), before);
});
