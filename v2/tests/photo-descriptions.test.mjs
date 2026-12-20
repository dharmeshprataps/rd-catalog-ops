import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture, secret} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {png, mp4} from './media-fixtures.mjs';
import {photoDescription, photoDescriptionView, galleryMediaView} from '../server/photo-descriptions.mjs';

async function setup(t) {
  const f = await fixture(t);
  f.setTime(Date.now());
  const response = await f.signup(), cookie = f.cookies(response), identity = await response.json();
  const api = (path, options = {}) => handleV2(f.request(path, options), f.env);
  const call = (tail = '', options = {}) => api(`shops/${identity.shop.id}${tail ? '/' + tail : ''}`, {cookie, ...options});
  const post = (tail, data) => call(tail, {method: 'POST', data});
  let colour = 30;
  const photo = () => putAsset(f.env, identity.shop.id, {bytes: png({colour: colour++}), provenance: 'seller_upload'});
  const create = async data => {
    const response = await post('products', {title: 'Seller dress', ...data});
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).product;
  };
  const get = async id => (await (await call('products/' + id)).json()).product;
  const patch = async (product, data) => {
    const response = await call('products/' + product.id, {method: 'PATCH', data: {expectedVersion: product.version, ...data}});
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).product;
  };
  const version = () => f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(identity.shop.id).draft_version;
  const publish = async () => {
    const response = await post('publish', {expectedVersion: version()});
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).publication;
  };
  const live = async () => (await (await api('storefront/' + identity.shop.slug)).json()).storefront;
  const state = () => Object.fromEntries(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all().map(({name}) => [name, f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
  return {...f, ...identity, cookie, api, call, post, photo, create, get, patch, version, publish, live, state};
}

test('photo descriptions are optional strict bounded text; legacy and malformed read values fall back without fabricated captions', () => {
  assert.equal(photoDescription('  Blouse back with tie detail.  '), 'Blouse back with tie detail.');
  assert.equal(photoDescription('   '), '');
  assert.equal(photoDescription(' ' + 'x'.repeat(250) + ' '), 'x'.repeat(250));
  for (const value of [undefined, null, 1, true, {}, [], 'x'.repeat(251), 'bad\0text']) assert.throws(() => photoDescription(value), error => error.status === 400);
  for (const value of [undefined, null, 1, {}, 'x'.repeat(251), 'bad\0text']) assert.equal(photoDescriptionView(value), '');
  assert.deepEqual(galleryMediaView({id: 'photo', kind: 'photo'}), {id: 'photo', kind: 'photo', altText: ''});
  assert.deepEqual(galleryMediaView({id: 'video', kind: 'video', altText: 'Not a photo description'}), {id: 'video', kind: 'video'});
});

test('per-product photo descriptions survive unrelated edits, cover changes and old-client reorder while explicit empty clears', async t => {
  const f = await setup(t), one = await f.photo(), two = await f.photo();
  let product = await f.create({media: [{assetId: one.id, altText: '  Full dress, front view.  '}, {assetId: two.id, altText: 'Hem embroidery close-up.'}], coverAssetId: one.id});
  assert.deepEqual(product.media.map(asset => asset.altText), ['Full dress, front view.', 'Hem embroidery close-up.']);
  product = await f.patch(product, {title: 'Seller title changed', description: 'Unrelated seller facts'});
  product = await f.patch(product, {coverAssetId: two.id});
  product = await f.patch(product, {media: [{assetId: two.id}, {assetId: one.id}]});
  assert.deepEqual(product.media.map(asset => [asset.id, asset.altText]), [[two.id, 'Hem embroidery close-up.'], [one.id, 'Full dress, front view.']]);
  assert.equal(product.coverAssetId, two.id);
  const another = await f.create({title: 'Another dress using the same source', media: [{assetId: one.id, altText: 'Shared frame showing this dress on the right.'}]});
  assert.equal(another.media[0].altText, 'Shared frame showing this dress on the right.');
  assert.equal((await f.get(product.id)).media.find(asset => asset.id === one.id).altText, 'Full dress, front view.');
  const library = (await (await f.call('assets')).json()).assets;
  assert.equal(library.some(asset => Object.hasOwn(asset, 'altText')), false);
  product = await f.patch(product, {media: [{assetId: two.id, altText: '   '}, {assetId: one.id}]});
  assert.equal(product.media[0].altText, '');
  assert.equal(product.media[1].altText, 'Full dress, front view.');
  const stored = f.db.prepare('SELECT asset_id,alt_text,position FROM v2_product_media WHERE product_id=? ORDER BY position').all(product.id);
  assert.deepEqual(stored.map(row => [row.asset_id, row.alt_text]), [[two.id, ''], [one.id, 'Full dress, front view.']]);
});

test('invalid descriptions, video fields and foreign assets cannot partially change gallery text or product versions', async t => {
  const f = await setup(t), photo = await f.photo(), video = await putAsset(f.env, f.shop.id, {bytes: mp4()});
  let product = await f.create({media: [{assetId: photo.id, altText: 'Saved description'}, {assetId: video.id}], coverAssetId: photo.id});
  assert.equal(Object.hasOwn(product.media.find(asset => asset.id === video.id), 'altText'), false);
  const before = f.state();
  const invalid = [null, 123, false, {}, [], 'x'.repeat(251), 'bad\0text'];
  for (const altText of invalid) {
    const response = await f.call('products/' + product.id, {method: 'PATCH', data: {expectedVersion: product.version, title: 'Must not save', media: [{assetId: photo.id, altText}, {assetId: video.id}]}});
    assert.equal(response.status, 400);
    assert.deepEqual(f.state(), before);
  }
  for (const altText of ['', 'Video detail']) {
    const response = await f.call('products/' + product.id, {method: 'PATCH', data: {expectedVersion: product.version, media: [{assetId: photo.id}, {assetId: video.id, altText}]}});
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'invalid_photo_description');
    assert.deepEqual(f.state(), before);
  }
  const foreign = randomUUID();
  assert.equal((await f.call('products/' + product.id, {method: 'PATCH', data: {expectedVersion: product.version, media: [{assetId: foreign, altText: 'Must not save'}]}})).status, 400);
  assert.deepEqual(f.state(), before);
  product = await f.patch(product, {media: [{assetId: photo.id, altText: ' ' + 'x'.repeat(250) + ' '}, {assetId: video.id}]});
  assert.equal(product.media[0].altText.length, 250);
});

test('descriptions use the existing exact-shop membership and version fences, with one complete concurrent winner', async t => {
  const f = await setup(t), photo = await f.photo(), initial = await f.create({media: [{assetId: photo.id, altText: 'Original text'}]});
  const otherResponse = await f.signup('description-foreign@example.test'), otherCookie = f.cookies(otherResponse), beforeForeign = f.state();
  assert.equal((await f.call('products/' + initial.id, {method: 'PATCH', cookie: otherCookie, data: {expectedVersion: 1, media: [{assetId: photo.id, altText: 'Foreign write'}]}})).status, 404);
  assert.deepEqual(f.state(), beforeForeign);
  f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id, f.user.id);
  const readOnly = f.state(), denied = await f.call('products/' + initial.id, {method: 'PATCH', data: {expectedVersion: 1, media: [{assetId: photo.id, altText: 'Viewer write'}]}});
  assert.equal(denied.status, 409);
  assert.deepEqual(f.state(), readOnly);
  f.db.prepare("UPDATE v2_memberships SET role='editor' WHERE shop_id=? AND account_id=?").run(f.shop.id, f.user.id);
  const changes = await Promise.all(['First complete text', 'Second complete text'].map(altText => f.call('products/' + initial.id, {method: 'PATCH', data: {expectedVersion: 1, title: altText, media: [{assetId: photo.id, altText}]}})));
  assert.deepEqual(changes.map(response => response.status).sort(), [200, 409]);
  const current = await f.get(initial.id);
  assert.equal(current.version, 2);
  assert.equal(current.media[0].altText, current.title);
  const after = f.state();
  assert.equal((await f.call('products/' + initial.id, {method: 'PATCH', data: {expectedVersion: 1, media: [{assetId: photo.id, altText: 'Stale text'}]}})).status, 409);
  assert.deepEqual(f.state(), after);
});

test('a failed gallery batch or membership revocation rolls back descriptions together with the product', async t => {
  const f = await setup(t), one = await f.photo(), two = await f.photo(), product = await f.create({title: 'Original title', media: [{assetId: one.id, altText: 'Original text'}]}), batch = f.DB.batch, before = f.state();
  f.DB.batch = async statements => {
    const gallery = statements.find(statement => statement.sql.startsWith('INSERT INTO v2_product_media'));
    gallery.sync = () => {throw Error('Synthetic association write failure');};
    return batch(statements);
  };
  const failed = await f.call('products/' + product.id, {method: 'PATCH', data: {expectedVersion: 1, title: 'Not saved', media: [{assetId: two.id, altText: 'Not saved text'}], coverAssetId: two.id}});
  assert.equal(failed.status, 503);
  assert.deepEqual(f.state(), before);
  f.DB.batch = async statements => {
    f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id, f.user.id);
    return batch(statements);
  };
  assert.equal((await f.call('products/' + product.id, {method: 'PATCH', data: {expectedVersion: 1, media: [{assetId: one.id, altText: 'Revoked text'}]}})).status, 409);
  assert.equal(f.db.prepare('SELECT title,version FROM v2_products WHERE id=?').get(product.id).version, 1);
  assert.equal(f.db.prepare('SELECT alt_text FROM v2_product_media WHERE product_id=?').get(product.id).alt_text, 'Original text');
});

test('source-created default descriptions and later attachment, source replay and re-import preserve seller photo text', async t => {
  const f = await setup(t), id = randomUUID(), externalId = 'PhotoDescriptionPost', stamp = new Date().toISOString(), url = `https://www.instagram.com/reel/${externalId}/`;
  f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,caption,status,metadata_json,created_at,updated_at) VALUES(?,?,'instagram',?,?,'Saved source','captured','{}',?,?)").run(id, f.shop.id, externalId, url, stamp, stamp);
  const sourcePhoto = await putAsset(f.env, f.shop.id, {bytes: png({colour: 100}), provenance: 'instagram_original', sourcePostId: id});
  f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,0)').run(id, sourcePhoto.id);
  const createdResponse = await f.post(`sources/${id}/product`, {title: 'Source dress', expectedSourceVersion: 1});
  assert.equal(createdResponse.status, 200);
  let sourceProduct = (await createdResponse.json()).product;
  assert.equal(sourceProduct.media[0].altText, '');
  sourceProduct = await f.patch(sourceProduct, {media: [{assetId: sourcePhoto.id, altText: 'Seller-confirmed source front view.'}]});
  const manualPhoto = await f.photo();
  let manual = await f.create({media: [{assetId: manualPhoto.id, altText: 'Seller-confirmed blouse back.'}]});
  const attached = await f.post(`sources/${id}/attach`, {productId: manual.id, expectedVersion: manual.version, expectedSourceVersion: 2});
  assert.equal(attached.status, 200, await attached.clone().text());
  manual = (await attached.json()).product;
  assert.deepEqual(manual.media.map(asset => asset.altText), ['Seller-confirmed blouse back.', '']);
  manual = await f.patch(manual, {media: [{assetId: manualPhoto.id}, {assetId: sourcePhoto.id, altText: 'Same frame, this product is on the left.'}]});
  const replay = await f.post(`sources/${id}/attach`, {productId: manual.id, expectedVersion: 1, expectedSourceVersion: 1});
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).reused, true);
  assert.equal((await f.get(sourceProduct.id)).media[0].altText, 'Seller-confirmed source front view.');
  assert.equal((await f.get(manual.id)).media[1].altText, 'Same frame, this product is on the left.');
  assert.equal((await f.post('imports', {profileUrl: 'https://www.instagram.com/synthetic_shop/', limit: 1, requestId: randomUUID()})).status, 201);
  const operator = (path, data) => f.api('operator/' + path, {method: 'POST', headers: {authorization: 'Bearer ' + secret}, data});
  const job = (await (await operator('jobs/claim', {kinds: ['instagram_import']})).json()).job;
  assert.equal((await operator(`jobs/${job.id}/source`, {leaseToken: job.leaseToken, externalId, url, caption: 'Updated saved capture', assetIds: [sourcePhoto.id]})).status, 200);
  assert.equal((await f.get(sourceProduct.id)).media[0].altText, 'Seller-confirmed source front view.');
  assert.equal((await f.get(manual.id)).media[1].altText, 'Same frame, this product is on the left.');
});

test('preview uses draft photo descriptions while published pages and rollback use only saved revision text, including legacy blanks', async t => {
  const f = await setup(t), photo = await f.photo();
  await f.call('', {method: 'PATCH', data: {expectedVersion: f.version(), whatsappNumber: '919876543210'}});
  let product = await f.create({status: 'active', media: [{assetId: photo.id, altText: 'Published full dress front.'}]});
  const first = await f.publish(), firstStored = f.db.prepare('SELECT * FROM v2_publications WHERE id=?').get(first.id);
  product = await f.patch(product, {media: [{assetId: photo.id, altText: 'Private draft close-up description.'}]});
  assert.equal((await (await f.call('preview')).json()).storefront.products[0].media[0].altText, 'Private draft close-up description.');
  assert.equal((await f.live()).products[0].media[0].altText, 'Published full dress front.');
  await f.publish();
  assert.equal((await f.live()).products[0].media[0].altText, 'Private draft close-up description.');
  assert.equal((await f.post('publications/rollback', {publicationId: first.id, expectedVersion: f.version()})).status, 200);
  assert.equal((await f.live()).products[0].media[0].altText, 'Published full dress front.');
  assert.equal((await f.get(product.id)).media[0].altText, 'Private draft close-up description.');
  assert.deepEqual(f.db.prepare('SELECT * FROM v2_publications WHERE id=?').get(first.id), firstStored);
  const currentId = f.db.prepare('SELECT published_revision_id FROM v2_shops WHERE id=?').get(f.shop.id).published_revision_id;
  const old = JSON.parse(f.db.prepare('SELECT snapshot_json FROM v2_publications WHERE id=?').get(currentId).snapshot_json);
  delete old.products[0].media[0].altText;
  f.db.prepare('UPDATE v2_publications SET snapshot_json=? WHERE id=?').run(JSON.stringify(old), currentId);
  const legacyStored = f.db.prepare('SELECT snapshot_json FROM v2_publications WHERE id=?').get(currentId).snapshot_json;
  assert.equal((await f.live()).products[0].media[0].altText, '');
  assert.equal(JSON.stringify(await f.live()).includes('Private draft close-up description.'), false);
  assert.equal(f.db.prepare('SELECT snapshot_json FROM v2_publications WHERE id=?').get(currentId).snapshot_json, legacyStored);
  assert.equal((await f.post('publications/rollback', {publicationId: currentId, expectedVersion: f.version()})).status, 200);
  assert.equal((await f.live()).products[0].media[0].altText, '');
  assert.equal((await f.get(product.id)).media[0].altText, 'Private draft close-up description.');
});
