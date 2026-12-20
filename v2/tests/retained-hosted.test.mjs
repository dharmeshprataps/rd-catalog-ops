import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture, origin, secret } from './helpers.mjs';
import { png, mp4 } from './media-fixtures.mjs';
import { sha256, errorResponse } from '../server/core.mjs';
import { requireOperator } from '../server/jobs.mjs';
import { inspectMedia, putAsset } from '../server/media.mjs';
import { readProducts } from '../server/storefront.mjs';
import { handleCatalog } from '../server/catalog.mjs';
import { handleRetainedHandover } from '../migrations/retained-hosted.mjs';
const SHOP = '3d16ce8b-473d-4fb4-a0c0-55e53b96d5bf', OWNER = 'dced0e97-3240-4130-bdc1-1729e991d7cd';
async function signed(content) { return { ...content, auditId: await sha256(JSON.stringify(content)) }; }
async function setup(t) {
    const f = await fixture(t), stamp = new Date().toISOString();
    f.db.prepare('INSERT INTO v2_accounts(id,email,display_name,password_hash,created_at) VALUES(?,?,?,?,?)').run(OWNER, 'pilot@example.test', 'Pilot owner', 'fixture-no-login', Date.now());
    f.db.prepare('INSERT INTO v2_shops(id,slug,name,created_at,updated_at) VALUES(?,?,?,?,?)').run(SHOP, 'pilot-retained', 'Pilot shop', stamp, stamp);
    f.db.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'owner',?)").run(SHOP, OWNER, stamp);
    const bytes = [png({ colour: 100 }), mp4()], shortcode = 'RetainedPost12', assets = [];
    for (const buffer of bytes) {
        const metadata = inspectMedia(buffer), video = metadata.kind === 'video';
        assets.push({ sha256: await sha256(buffer), shortcode, kind: metadata.kind, mimeType: metadata.mimeType, byteSize: buffer.length, width: metadata.width, height: metadata.height, durationMs: metadata.durationMs, verification: video ? 'ffprobe-frames-v1' : 'instagram-rendered-media-v1', ...(video ? { frameCount: 60 } : {}) });
    }
    const garment = { sampleId: 'product-123456789abc', requestId: randomUUID(), title: 'Audited retained garment', description: 'Inferred from original source: flared skirt.', measurementNotes: 'Saved source observations: flared skirt. Confirm the fit and physical measurements.', sources: [{ shortcode, videoHash: assets[1].sha256, units: [1] }], photos: [{ shortcode, hash: assets[0].sha256, sharedPost: false }] };
    const manifest = await signed({ schemaVersion: 1, shopId: SHOP, accountId: OWNER, sources: [{ shortcode, url: `https://www.instagram.com/reel/${shortcode}/` }], assets, garments: [garment] });
    const invoke = async (body, { manifest: approved = manifest, authorized = true, method = 'POST' } = {}) => { const multipart = body instanceof FormData, headers = { ...(authorized ? { authorization: 'Bearer ' + secret } : {}), ...(!multipart ? { 'content-type': 'application/json' } : {}) }; try {
        const request = new Request(origin + '/api/v2/operator/retained-handover', { method, headers, ...(method === 'POST' ? { body: multipart ? body : JSON.stringify(body) } : {}) });
        await requireOperator(request, f.env);
        return await handleRetainedHandover(request, f.env, approved);
    }
    catch (error) {
        return errorResponse(error);
    } };
    const form = (index = 0, extra = {}) => { const data = new FormData(); data.set('action', 'asset'); data.set('auditId', extra.auditId ?? manifest.auditId); data.set('sha256', extra.hash ?? assets[index].sha256); data.set('file', new Blob([extra.bytes ?? bytes[index]]), 'original.asset'); for (const [key, value] of Object.entries(extra.fields || {}))
        data.set(key, value); return data; };
    const upload = (index = 0, extra = {}, options = {}) => invoke(form(index, extra), options);
    const stage = async () => { for (let i = 0; i < assets.length; i++) {
        const response = await upload(i);
        assert.equal(response.status, 201, await response.clone().text());
    } };
    const finish = (extra = {}, options = {}) => invoke({ action: 'garment', auditId: manifest.auditId, sampleId: garment.sampleId, ...extra }, options);
    const versions = () => ({ shop: f.db.prepare('SELECT draft_version FROM v2_shops WHERE id=?').get(SHOP).draft_version, sources: f.db.prepare('SELECT id,version,metadata_json FROM v2_sources ORDER BY id').all() });
    return { ...f, SHOP, OWNER, bytes, assets, manifest, garment, invoke, form, upload, stage, finish, versions };
}
test('the operator handover accepts only the fixed deployment manifest, exact audit and one bounded action', async (t) => {
    const f = await setup(t);
    assert.equal((await f.invoke({ action: 'garment', auditId: f.manifest.auditId, sampleId: f.garment.sampleId }, { authorized: false })).status, 401);
    assert.equal((await f.invoke({}, { method: 'GET' })).status, 405);
    assert.equal((await f.finish({ shopId: randomUUID() })).status, 400);
    assert.equal((await f.finish({ sampleId: 'product-ffffffffffff' })).status, 400);
    assert.equal((await f.finish({ auditId: 'a'.repeat(64) })).status, 409);
    assert.equal((await f.upload(0, { auditId: 'b'.repeat(64) })).status, 409);
    assert.equal((await f.upload(0, { hash: 'c'.repeat(64) })).status, 400);
    assert.equal((await f.upload(0, { fields: { quality: '{"verified":true}' } })).status, 400);
    const duplicate = f.form();
    duplicate.append('sha256', f.assets[0].sha256);
    assert.equal((await f.invoke(duplicate)).status, 400);
    const { auditId, ...content } = f.manifest, wrong = await signed({ ...content, shopId: randomUUID() });
    assert.equal((await f.invoke(f.form(), { manifest: wrong })).status, 503);
    assert.equal((await f.invoke(f.form(), { manifest: { ...f.manifest, garments: [] } })).status, 503);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_sources').get().n, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_assets').get().n, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 0);
});
test('upload hash, metadata and media validation reject wrong originals before creating source or asset records', async (t) => {
    const f = await setup(t);
    for (const bytes of [png({ colour: 101 }), Buffer.from('<html>Instagram sign up</html>')])
        assert.ok((await f.upload(0, { bytes })).status >= 400);
    const { auditId, ...content } = f.manifest, badAssets = structuredClone(content.assets);
    badAssets[0].width = 100;
    const wrong = await signed({ ...content, assets: badAssets });
    assert.equal((await f.invoke(f.form(), { manifest: wrong })).status, 409);
    assert.equal(f.objects.size, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_assets').get().n, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_sources').get().n, 0);
    const tooLarge = new Request(origin + '/api/v2/operator/retained-handover', { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=test', 'content-length': String(26 * 1024 * 1024) }, body: 'small' });
    await assert.rejects(handleRetainedHandover(tooLarge, f.env, f.manifest), error => error.status === 413);
});
test('interrupted asset upload is private and resumes immutably without a worker job or duplicate relationship', async (t) => {
    const f = await setup(t);
    f.bucket.failPut = true;
    assert.equal((await f.upload()).status, 503);
    let row = f.db.prepare('SELECT * FROM v2_assets').get();
    assert.equal(row.validation_status, 'uploading');
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_source_assets').get().n, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_events').get().n, 0);
    assert.equal(f.versions().shop, 1);
    f.bucket.failPut = false;
    const r = await f.upload();
    assert.equal(r.status, 201, await r.clone().text());
    const result = await r.json();
    assert.equal(result.asset.id, row.id);
    assert.equal(result.reused, true);
    assert.equal(result.auditId, f.manifest.auditId);
    assert.equal(result.asset.validationStatus, 'ready');
    assert.equal(f.versions().shop, 2);
    const before = f.versions();
    assert.equal((await f.upload()).status, 201);
    assert.deepEqual(f.versions(), before);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_assets').get().n, 1);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_source_assets').get().n, 1);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 0);
});
test('first attachment bumps versions once; full replay preserves seller edits, exact gallery and unrelated records', async (t) => {
    const f = await setup(t), other = randomUUID(), stamp = new Date().toISOString();
    f.db.prepare('INSERT INTO v2_products(id,shop_id,title,created_at,updated_at) VALUES(?,?,?,?,?)').run(other, SHOP, 'Existing seller product', stamp, stamp);
    const untouched = f.db.prepare('SELECT * FROM v2_products WHERE id=?').get(other);
    await f.stage();
    assert.equal(f.versions().shop, 3);
    for (const asset of f.assets) {
        const row = f.db.prepare('SELECT * FROM v2_assets WHERE sha256=?').get(asset.sha256);
        assert.equal(row.validation_status, 'ready');
        assert.equal(JSON.parse(row.quality_json).verifiedSha256, asset.sha256);
        if (asset.kind === 'video') {
            assert.equal(JSON.parse(row.quality_json).fullDecode, true);
            assert.equal(JSON.parse(row.quality_json).frameCount, 60);
        }
    }
    const first = await f.finish();
    assert.equal(first.status, 200, await first.clone().text());
    const result = await first.json();
    assert.equal(result.sampleId, f.garment.sampleId);
    assert.equal(result.auditId, f.manifest.auditId);
    assert.equal(result.reused, false);
    let p = (await readProducts(f.env, SHOP)).find(p => p.id === result.productId);
    assert.equal(p.status, 'draft');
    assert.equal(p.priceOnRequest, true);
    assert.deepEqual(p.reelUrls, [f.manifest.sources[0].url]);
    assert.equal(p.media.length, 2);
    assert.equal(p.measurements.notesSource, 'inferred');
    assert.ok(Object.values(p.measurements.values).every(value => value === null));
    const request = new Request(origin + `/api/v2/shops/${SHOP}/products/${p.id}`, { method: 'PATCH', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ expectedVersion: p.version, title: 'Seller correction', description: 'Seller facts', media: [], coverAssetId: null, measurements: { notes: 'Seller fit note', notesSource: 'seller' } }) });
    const edited = await handleCatalog(request, f.env, { id: OWNER }, SHOP, 'products/' + p.id);
    assert.equal(edited.status, 200);
    p = (await edited.json()).product;
    const before = f.versions(), eventCount = f.db.prepare('SELECT COUNT(*) n FROM v2_events').get().n;
    await f.stage();
    assert.equal((await (await f.finish()).json()).reused, true);
    assert.deepEqual(f.versions(), before);
    const after = (await readProducts(f.env, SHOP)).find(p => p.id === result.productId);
    assert.equal(after.title, 'Seller correction');
    assert.equal(after.description, 'Seller facts');
    assert.deepEqual(after.media, []);
    assert.equal(after.measurements.notes, 'Seller fit note');
    assert.equal(after.version, p.version);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_events').get().n, eventCount);
    assert.deepEqual(f.db.prepare('SELECT * FROM v2_products WHERE id=?').get(other), untouched);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n, 0);
});
test('garments require every matching staged byte proof, ready source link and readable original', async (t) => {
    const f = await setup(t);
    assert.equal((await f.finish()).status, 409);
    await f.stage();
    const row = f.db.prepare("SELECT * FROM v2_assets WHERE kind='photo'").get(), receipt = f.db.prepare("SELECT * FROM v2_events WHERE type='retained_sample_asset' AND json_extract(payload_json,'$.assetId')=?").get(row.id);
    f.db.prepare('DELETE FROM v2_events WHERE id=?').run(receipt.id);
    assert.equal((await f.finish()).status, 409);
    assert.equal((await f.upload()).status, 201);
    const original = f.objects.get(row.object_key), corrupt = new Uint8Array(original.bytes);
    corrupt[corrupt.length - 1] ^= 1;
    f.objects.set(row.object_key, { ...original, bytes: corrupt });
    assert.equal((await f.finish()).status, 409);
    f.objects.set(row.object_key, original);
    f.objects.delete(row.object_key);
    assert.equal((await f.finish()).status, 409);
    assert.equal((await f.upload()).status, 201);
    f.db.prepare("UPDATE v2_assets SET validation_status='rejected' WHERE id=?").run(row.id);
    assert.equal((await f.finish()).status, 409);
    assert.equal((await f.upload()).status, 409);
    assert.equal(f.db.prepare('SELECT validation_status FROM v2_assets WHERE id=?').get(row.id).validation_status, 'rejected');
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n, 0);
});
test('colliding seller assets, source identities, audit receipts and object bytes are never overwritten', async (t) => {
    const f = await setup(t), existing = await putAsset(f.env, SHOP, { bytes: f.bytes[0], provenance: 'seller_upload' }), before = f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(existing.id);
    assert.equal((await f.upload()).status, 409);
    assert.deepEqual(f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(existing.id), before);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_sources').get().n, 0);
    const g = await setup(t);
    const key = `v2/${SHOP}/assets/${g.assets[0].sha256}`;
    g.objects.set(key, { bytes: new Uint8Array([1, 2, 3]), httpMetadata: {} });
    assert.equal((await g.upload()).status, 409);
    assert.deepEqual(g.objects.get(key).bytes, new Uint8Array([1, 2, 3]));
    assert.equal(g.db.prepare('SELECT COUNT(*) n FROM v2_source_assets').get().n, 0);
    const h = await setup(t);
    await h.stage();
    const event = h.db.prepare("SELECT * FROM v2_events WHERE type='retained_sample_asset' LIMIT 1").get();
    h.db.prepare('UPDATE v2_events SET payload_json=? WHERE id=?').run('{}', event.id);
    const input = h.assets.findIndex(asset => JSON.parse(event.payload_json).sha256 === asset.sha256);
    assert.equal((await h.upload(input)).status, 409);
    assert.equal(h.db.prepare('SELECT payload_json FROM v2_events WHERE id=?').get(event.id).payload_json, '{}');
});
test('owner loss during object writes leaves media private and cannot finalize links or receipts', async (t) => {
    const f = await setup(t), put = f.bucket.put;
    f.bucket.put = async (...args) => { const result = await put(...args); f.db.prepare("UPDATE v2_memberships SET role='editor' WHERE shop_id=? AND account_id=?").run(SHOP, OWNER); return result; };
    assert.equal((await f.upload()).status, 403);
    assert.equal(f.db.prepare('SELECT validation_status FROM v2_assets').get().validation_status, 'uploading');
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_source_assets').get().n, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_events').get().n, 0);
    assert.equal(f.versions().shop, 1);
    f.db.prepare("UPDATE v2_memberships SET role='owner' WHERE shop_id=? AND account_id=?").run(SHOP, OWNER);
    f.bucket.put = put;
    assert.equal((await f.upload()).status, 201);
    assert.equal(f.versions().shop, 2);
});
test('owner demotion immediately before the garment transaction cannot create a product or receipt', async (t) => {
    const f = await setup(t);
    await f.stage();
    const before = f.versions(), batch = f.env.DB.batch;
    f.env.DB.batch = async (statements) => { if (statements.some(statement => statement.sql.includes('INSERT INTO v2_products')))
        f.db.prepare("UPDATE v2_memberships SET role='editor' WHERE shop_id=? AND account_id=?").run(SHOP, OWNER); return batch(statements); };
    assert.equal((await f.finish()).status, 409);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_products').get().n, 0);
    assert.equal(f.db.prepare("SELECT COUNT(*) n FROM v2_events WHERE type='retained_sample_garment'").get().n, 0);
    assert.deepEqual(f.versions(), before);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n, 0);
});

test('the retained hosted handover defaults old photo inserts and a full replay preserves later per-photo seller descriptions', async t => {
    const f = await setup(t);
    await f.stage();
    const finished = await f.finish();
    assert.equal(finished.status, 200);
    const {productId} = await finished.json(), product = (await readProducts(f.env, SHOP)).find(value => value.id === productId);
    assert.equal(product.media.find(asset => asset.kind === 'photo').altText, '');
    const media = product.media.map(asset => ({assetId: asset.id, ...(asset.kind === 'photo' ? {altText: 'Seller description after retained handover.'} : {})}));
    const request = new Request(origin + `/api/v2/shops/${SHOP}/products/${productId}`, {method: 'PATCH', headers: {origin, 'content-type': 'application/json'}, body: JSON.stringify({expectedVersion: product.version, media})});
    const edited = await handleCatalog(request, f.env, {id: OWNER}, SHOP, 'products/' + productId);
    assert.equal(edited.status, 200);
    const saved = (await edited.json()).product, before = f.versions();
    await f.stage();
    assert.equal((await (await f.finish()).json()).reused, true);
    const after = (await readProducts(f.env, SHOP)).find(value => value.id === productId);
    assert.deepEqual(after.media, saved.media);
    assert.equal(after.media.find(asset => asset.kind === 'photo').altText, 'Seller description after retained handover.');
    assert.deepEqual(f.versions(), before);
});
