import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './helpers.mjs';
import { handleV2 } from '../server/app.mjs';
import { putAsset } from '../server/media.mjs';
import { png } from './media-fixtures.mjs';
import { DEFAULT_THEME } from '../server/config.mjs';
async function setup(t) {
    const f = await fixture(t);
    f.setTime(Date.now());
    const response = await f.signup('assigned-owner@example.test', { shopName: 'Alpha owner' }), identity = await response.json(), cookie = f.cookies(response), otherResponse = await f.signup('other-owner@example.test', { shopName: 'Foreign private shop' }), other = await otherResponse.json(), otherCookie = f.cookies(otherResponse);
    const api = (path, options = {}) => handleV2(f.request(path, options), f.env), get = (path, options = {}) => api(path, { cookie, ...options });
    const stamp = new Date().toISOString();
    const addShop = (name, role, { assigned = true } = {}) => { const id = randomUUID(), slug = 'shop-' + id.slice(0, 12); f.db.prepare('INSERT INTO v2_shops(id,slug,name,description,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, slug, name, 'Private assigned description', stamp, stamp); f.db.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'owner',?)").run(id, other.user.id, stamp); if (assigned)
        f.db.prepare('INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,?,?)').run(id, identity.user.id, role, stamp); f.db.prepare('INSERT INTO v2_themes(shop_id,config_json,version,updated_at) VALUES(?,?,1,?)').run(id, JSON.stringify(DEFAULT_THEME), stamp); return { id, slug, name, role }; };
    const editor = addShop('Beta editor', 'editor'), viewer = addShop('Gamma viewer', 'viewer');
    const state = () => JSON.stringify(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all().map(({ name }) => [name, f.db.prepare('SELECT * FROM ' + name).all()]));
    const overview = async (id) => { const r = await get('shops/' + id + '/onboarding'); assert.equal(r.status, 200, await r.clone().text()); return (await r.json()).onboarding; };
    const directory = async (page = 1, options = {}) => { const r = await get('shops/onboarding-directory?page=' + page, options); assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
    return { ...f, ...identity, cookie, other, otherCookie, api, get, addShop, editor, viewer, state, overview, directory };
}
test('sessions and the assigned-shop directory expose only the signed-in member shops across owner/editor/viewer roles', async (t) => {
    const f = await setup(t), expected = [f.shop.id, f.editor.id, f.viewer.id].sort(), before = f.state();
    const session = await (await f.get('session')).json(), shops = await (await f.get('shops')).json(), directory = await f.directory();
    assert.deepEqual(session.shops.map(shop => shop.id).sort(), expected);
    assert.deepEqual(shops.shops.map(shop => shop.id).sort(), expected);
    assert.deepEqual(directory.shops.map(shop => shop.id).sort(), expected);
    assert.equal(directory.totalShops, 3);
    assert.equal(directory.totalPages, 1);
    assert.equal(directory.page, 1);
    assert.deepEqual(directory.shops.map(shop => shop.role), ['owner', 'editor', 'viewer']);
    for (const shop of directory.shops)
        assert.deepEqual(Object.keys(shop).sort(), ['id', 'slug', 'name', 'role'].sort());
    const { user } = session;
    assert.deepEqual(Object.keys(user).sort(), ['id', 'email', 'displayName'].sort());
    assert.equal(user.id, f.user.id);
    for (const id of expected) {
        const overview = await f.overview(id);
        assert.equal(overview.canEdit, id !== f.viewer.id);
        assert.equal(overview.canPublish, id !== f.viewer.id);
    }
    assert.equal(f.state(), before);
    for (const value of ['password_hash', 'token_hash', 'lease_token', 'object_key', 'other-owner@example.test', f.other.shop.id, f.other.shop.name])
        assert.ok(!JSON.stringify({ session, shops, directory }).includes(value), value);
});
test('each assigned shop overview counts only its own state and offers only same-shop corrective product IDs', async (t) => {
    const f = await setup(t), photo = await putAsset(f.env, f.editor.id, { bytes: png() }), productId = randomUUID(), foreignPhoto = await putAsset(f.env, f.other.shop.id, { bytes: png({ colour: 80 }) }), sourceId = randomUUID(), stamp = new Date().toISOString();
    f.db.prepare('INSERT INTO v2_products(id,shop_id,title,status,cover_asset_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(productId, f.editor.id, 'Editor-only draft', 'draft', photo.id, stamp, stamp);
    f.db.prepare('INSERT INTO v2_product_media(product_id,asset_id,position) VALUES(?,?,0)').run(productId, photo.id);
    f.db.prepare("UPDATE v2_shops SET whatsapp_number='15555550123' WHERE id=?").run(f.editor.id);
    f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,status,created_at,updated_at) VALUES(?,?,'instagram','ForeignCross12','https://www.instagram.com/reel/ForeignCross12/','captured',?,?)").run(sourceId, f.viewer.id, stamp, stamp);
    f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,0)').run(sourceId, foreignPhoto.id);
    const before = f.state(), owner = await f.overview(f.shop.id), editor = await f.overview(f.editor.id), viewer = await f.overview(f.viewer.id);
    assert.equal(owner.counts.readyPhotos, 0);
    assert.equal(owner.counts.products, 0);
    assert.equal(editor.counts.readyPhotos, 1);
    assert.equal(editor.counts.draftProducts, 1);
    assert.equal(editor.nextAction.productId, productId);
    assert.equal(viewer.counts.readyPhotos, 0);
    assert.equal(viewer.counts.usableSources, 0);
    assert.equal(viewer.counts.sources, 1);
    assert.equal(viewer.canEdit, false);
    assert.ok(!JSON.stringify({ owner, viewer }).includes(productId));
    assert.equal(f.state(), before);
});
test('foreign shop IDs, route hints and spoofed identity headers never grant directory or overview authority', async (t) => {
    const f = await setup(t), before = f.state();
    for (const path of ['shops/' + f.other.shop.id + '/onboarding', 'shops/' + f.other.shop.id + '/readiness', 'shops/' + f.other.shop.id + '/products']) {
        const r = await f.get(path);
        assert.equal(r.status, 404);
        assert.equal((await r.json()).error.code, 'shop_not_found');
    }
    assert.equal((await f.api('shops/onboarding-directory?page=1')).status, 401);
    assert.equal((await f.api('shops/' + f.shop.id + '/onboarding')).status, 401);
    const headers = { 'x-shop-id': f.other.shop.id, 'oai-authenticated-user-id': f.other.user.id, 'oai-authenticated-user-email': f.other.user.email };
    const session = await (await f.get('session?shopId=' + f.other.shop.id + '&shop=' + f.other.shop.slug + '&shopSlug=' + f.other.shop.slug, { headers })).json(), directory = await f.directory(1, { headers });
    assert.equal(session.user.id, f.user.id);
    assert.ok(!session.shops.some(shop => shop.id === f.other.shop.id));
    assert.ok(!directory.shops.some(shop => shop.id === f.other.shop.id));
    const output = JSON.stringify(directory);
    assert.ok(!output.includes(f.other.shop.name));
    assert.ok(!output.includes(f.other.user.email));
    assert.equal(f.state(), before);
});
test('membership revocation removes an assigned shop immediately while a zero-shop session creates nothing', async (t) => {
    const f = await setup(t);
    f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.editor.id, f.user.id);
    let directory = await f.directory();
    assert.equal(directory.totalShops, 2);
    assert.ok(!directory.shops.some(shop => shop.id === f.editor.id));
    assert.equal((await f.get('shops/' + f.editor.id + '/onboarding')).status, 404);
    f.db.prepare('DELETE FROM v2_memberships WHERE account_id=?').run(f.user.id);
    const before = f.state(), session = await (await f.get('session')).json();
    assert.equal(session.user.id, f.user.id);
    assert.deepEqual(session.shops, []);
    assert.equal(session.shop, null);
    directory = await f.directory();
    assert.deepEqual(directory, { shops: [], page: 1, totalPages: 1, totalShops: 0 });
    assert.equal(f.state(), before);
    const conflict = await f.get('shops', { method: 'POST', data: { name: 'Do not claim foreign shop', slug: f.other.shop.slug } });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).error.code, 'slug_in_use');
    assert.equal(f.state(), before);
});
test('onboarding rechecks revocation and role demotion before returning a private overview', async (t) => {
    const f = await setup(t), prepare = f.env.DB.prepare.bind(f.env.DB);
    let triggered = false;
    f.env.DB.prepare = sql => { const statement = prepare(sql); if (!triggered && sql.includes('AS imports_paused')) {
        const first = statement.first.bind(statement);
        statement.first = async (...args) => { const result = await first(...args); triggered = true; f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id, f.user.id); return result; };
    } return statement; };
    const denied = await f.get('shops/' + f.shop.id + '/onboarding');
    assert.equal(triggered, true);
    assert.equal(denied.status, 404);
    assert.equal((await denied.json()).onboarding, undefined);
    f.env.DB.prepare = prepare;
    f.db.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'owner',?)").run(f.shop.id, f.user.id, new Date().toISOString());
    triggered = false;
    f.env.DB.prepare = sql => { const statement = prepare(sql); if (!triggered && sql.includes('AS imports_paused')) {
        const first = statement.first.bind(statement);
        statement.first = async (...args) => { const result = await first(...args); triggered = true; f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id, f.user.id); return result; };
    } return statement; };
    const demoted = await f.overview(f.shop.id);
    assert.equal(triggered, true);
    assert.equal(demoted.canEdit, false);
    assert.equal(demoted.canPublish, false);
});
test('directory pagination includes assignments beyond the session cap with stable case-insensitive name order', async (t) => {
    const f = await setup(t);
    f.db.prepare("UPDATE v2_shops SET name='alpha OWNER' WHERE id=?").run(f.shop.id);
    for (let index = 0; index < 102; index++)
        f.addShop('Retailer ' + String(index).padStart(3, '0'), index % 3 === 0 ? 'owner' : index % 3 === 1 ? 'editor' : 'viewer');
    const before = f.state(), expected = f.db.prepare('SELECT s.id,s.slug,s.name,m.role FROM v2_shops s JOIN v2_memberships m ON m.shop_id=s.id WHERE m.account_id=? ORDER BY s.name COLLATE NOCASE,s.slug,s.id').all(f.user.id).map(row => ({ ...row })), found = [];
    const first = await f.directory();
    assert.equal(first.totalShops, 105);
    assert.equal(first.totalPages, 35);
    for (let page = 1; page <= first.totalPages; page++) {
        const result = page === 1 ? first : await f.directory(page);
        assert.equal(result.page, page);
        assert.ok(result.shops.length <= 3);
        found.push(...result.shops);
    }
    assert.deepEqual(found, expected);
    assert.equal(new Set(found.map(shop => shop.id)).size, 105);
    assert.ok(!found.some(shop => shop.id === f.other.shop.id));
    const clamped = await f.directory(99999);
    assert.equal(clamped.page, 35);
    assert.deepEqual(clamped.shops, expected.slice(-3));
    assert.equal(f.state(), before);
    const session = await (await f.get('session')).json();
    assert.ok(session.shops.length <= 100);
    assert.equal((await f.overview(found.at(-1).id)).canEdit, found.at(-1).role !== 'viewer');
    const omitted = found.find(shop => !session.shops.some(assigned => assigned.id === shop.id));
    assert.ok(omitted);
    const selected = await (await f.get('session?shopSlug=' + omitted.slug)).json();
    assert.equal(selected.shop.id, omitted.id);
    assert.ok(selected.shops.some(shop => shop.id === omitted.id));
    assert.ok(selected.shops.length <= 100);
    f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(omitted.id, f.user.id);
    const revoked = await (await f.get('session?shopSlug=' + omitted.slug)).json();
    assert.ok(!revoked.shops.some(shop => shop.id === omitted.id));
    assert.notEqual(revoked.shop?.id, omitted.id);
});
test('directory and overview reads have a constant bounded query budget and never write completion or jobs', async (t) => {
    const f = await setup(t), stamp = new Date().toISOString();
    for (let index = 0; index < 80; index++)
        f.db.prepare('INSERT INTO v2_products(id,shop_id,title,status,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(randomUUID(), f.shop.id, 'Saved draft ' + index, 'draft', stamp, stamp);
    const before = f.state(), prepare = f.env.DB.prepare.bind(f.env.DB), queries = [];
    f.env.DB.prepare = sql => { queries.push(sql); return prepare(sql); };
    await f.directory();
    assert.ok(queries.length <= 5, 'directory query budget ' + queries.length);
    assert.ok(queries.every(sql => /^\s*(?:SELECT|WITH)\b/i.test(sql) && !/\b(?:INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE)\b/i.test(sql)), 'directory must read only');
    queries.length = 0;
    await f.overview(f.shop.id);
    assert.ok(queries.length <= 14, 'overview query budget ' + queries.length);
    assert.ok(queries.every(sql => /^\s*(?:SELECT|WITH)\b/i.test(sql) && !/\b(?:INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE)\b/i.test(sql)), 'overview must read only');
    assert.equal(f.state(), before);
    for (const id of [f.shop.id, f.editor.id, f.viewer.id])
        assert.equal((await f.get('shops/' + id + '/onboarding', { method: 'POST', data: { complete: true } })).status, 405);
    assert.equal(f.state(), before);
});
test('directory rejects malformed or duplicated page selectors and non-read methods without side effects', async (t) => {
    const f = await setup(t), before = f.state();
    for (const query of ['page=0', 'page=-1', 'page=1.5', 'page=01', 'page=1000000000', 'page=all', 'page=1&page=2']) {
        const response = await f.get('shops/onboarding-directory?' + query);
        assert.equal(response.status, 400, query);
        assert.equal((await response.json()).error.code, 'invalid_page');
    }
    assert.equal((await f.get('shops/onboarding-directory', { method: 'POST', data: { page: 1 } })).status, 405);
    assert.equal(f.state(), before);
});
