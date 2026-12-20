import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID, createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localRuntime} from '../dev/runtime.mjs';
import {readProducts} from '../server/storefront.mjs';
import {png} from './media-fixtures.mjs';

const migrations = new URL('../../platform/hosted/drizzle/', import.meta.url);
async function preDescriptionDatabase(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql') && Number.parseInt(name) < 13).sort())
    db.exec(await readFile(new URL(name, migrations), 'utf8'));
  return db;
}
function retainedRows(db) {
  const owner = randomUUID(), shop = randomUUID(), product = randomUUID(), asset = randomUUID(), stamp = '2026-12-20T10:00:00.000Z';
  const bytes = png({colour: 111}), digest = createHash('sha256').update(bytes).digest('hex'), key = `v2/${shop}/assets/${digest}`;
  db.prepare('INSERT INTO v2_accounts(id,email,display_name,password_hash,created_at) VALUES(?,?,?,?,?)').run(owner, 'retained-description@example.test', 'Retained seller', 'retained-password-hash', 1);
  db.prepare('INSERT INTO v2_shops(id,slug,name,created_at,updated_at) VALUES(?,?,?,?,?)').run(shop, 'retained--description', 'Retained shop', stamp, stamp);
  db.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'owner',?)").run(shop, owner, stamp);
  db.prepare("INSERT INTO v2_assets(id,shop_id,object_key,sha256,kind,mime_type,byte_size,width,height,provenance,validation_status,created_at) VALUES(?,?,?,?,'photo','image/png',?,32,32,'seller_upload','ready',?)").run(asset, shop, key, digest, bytes.length, stamp);
  db.prepare('INSERT INTO v2_products(id,shop_id,title,cover_asset_id,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(product, shop, 'Retained original dress', asset, stamp, stamp);
  db.prepare('INSERT INTO v2_product_media(product_id,asset_id,position) VALUES(?,?,7)').run(product, asset);
  return {owner, shop, product, asset, bytes, key, stamp};
}

test('the actual additive hosted migration preserves old associations, original metadata and import inserts without an altText field', async () => {
  const db = await preDescriptionDatabase();
  try {
    const ids = retainedRows(db), before = {
      account: db.prepare('SELECT * FROM v2_accounts WHERE id=?').get(ids.owner),
      shop: db.prepare('SELECT * FROM v2_shops WHERE id=?').get(ids.shop),
      product: db.prepare('SELECT * FROM v2_products WHERE id=?').get(ids.product),
      asset: db.prepare('SELECT * FROM v2_assets WHERE id=?').get(ids.asset),
      association: db.prepare('SELECT * FROM v2_product_media').get(),
    };
    const sql = await readFile(new URL('0013_product_photo_alt_text.sql', migrations), 'utf8');
    assert.match(sql, /^ALTER TABLE `v2_product_media` ADD `alt_text` text DEFAULT '' NOT NULL;/);
    db.exec(sql);
    assert.deepEqual({...db.prepare('SELECT * FROM v2_product_media').get()}, {...before.association, alt_text: ''});
    for (const [table, key, id] of [['v2_accounts', 'account', ids.owner], ['v2_shops', 'shop', ids.shop], ['v2_products', 'product', ids.product], ['v2_assets', 'asset', ids.asset]])
      assert.deepEqual(db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id), before[key]);
    const another = randomUUID();
    db.prepare('INSERT INTO v2_products(id,shop_id,title,created_at,updated_at) VALUES(?,?,?,?,?)').run(another, ids.shop, 'Imported later dress', ids.stamp, ids.stamp);
    db.prepare('INSERT INTO v2_product_media(product_id,asset_id,position) VALUES(?,?,0)').run(another, ids.asset);
    assert.equal(db.prepare('SELECT alt_text FROM v2_product_media WHERE product_id=?').get(another).alt_text, '');
    db.prepare('UPDATE v2_product_media SET alt_text=? WHERE product_id=? AND asset_id=?').run('Only this product describes the shared frame.', ids.product, ids.asset);
    assert.equal(db.prepare('SELECT alt_text FROM v2_product_media WHERE product_id=?').get(another).alt_text, '');
    const journal = JSON.parse(await readFile(new URL('meta/_journal.json', migrations), 'utf8'));
    assert.equal(journal.entries.filter(entry => entry.idx === 13 && entry.tag === '0013_product_photo_alt_text').length, 1);
    const snapshot = JSON.parse(await readFile(new URL('meta/0013_snapshot.json', migrations), 'utf8'));
    assert.equal(snapshot.tables.v2_product_media.columns.alt_text.notNull, true);
    assert.equal(snapshot.tables.v2_product_media.columns.alt_text.default, "''");
  } finally { db.close(); }
});

test('reopening a retained pre-0013 local workspace adds the column once and keeps originals, IDs, account credentials and later descriptions', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'catalogue-photo-description-upgrade-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const db = await preDescriptionDatabase(path.join(directory, 'catalogue.sqlite')), ids = retainedRows(db);
  db.close();
  const file = path.join(directory, 'objects', ...ids.key.split('/'));
  await mkdir(path.dirname(file), {recursive: true});
  await writeFile(file, ids.bytes);
  let runtime = await localRuntime(directory);
  try {
    const products = await readProducts(runtime, ids.shop);
    assert.equal(products[0].id, ids.product);
    assert.equal(products[0].media[0].id, ids.asset);
    assert.equal(products[0].media[0].position, 7);
    assert.equal(products[0].media[0].altText, '');
    await runtime.DB.prepare('UPDATE v2_product_media SET alt_text=? WHERE product_id=? AND asset_id=?').bind('Saved after local upgrade.', ids.product, ids.asset).run();
  } finally { runtime.close(); }
  runtime = await localRuntime(directory);
  try {
    assert.equal((await readProducts(runtime, ids.shop))[0].media[0].altText, 'Saved after local upgrade.');
    assert.equal((await runtime.DB.prepare('SELECT password_hash FROM v2_accounts WHERE id=?').bind(ids.owner).first()).password_hash, 'retained-password-hash');
    const columns = (await runtime.DB.prepare('PRAGMA table_info(v2_product_media)').all()).results;
    assert.equal(columns.filter(column => column.name === 'alt_text').length, 1);
    assert.deepEqual(await readFile(file), ids.bytes);
  } finally { runtime.close(); }
});
