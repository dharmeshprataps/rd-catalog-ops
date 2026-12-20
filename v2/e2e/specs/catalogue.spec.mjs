import {randomUUID} from 'node:crypto';
import {test, expect, signIn} from '../fixtures.mjs';
import {png} from '../../tests/media-fixtures.mjs';
import {putAsset} from '../../server/media.mjs';

test('a seller uploads a photo, publishes a dress and keeps later edits private', async ({page, catalogue, playwright}) => {
  const seller = await catalogue.account('owner');
  const title = 'Rose embroidered lehenga';
  const number = '12025550123';
  await signIn(page, seller);
  const shopPath = '/api/v2/shops/' + seller.shop.id;
  const settings = await page.request.patch(shopPath, {
    headers: {origin: catalogue.origin}, data: {expectedVersion: seller.shop.draftVersion, whatsappNumber: number}
  });
  expect(settings.status()).toBe(200);
  await page.reload();
  await page.locator('#add-product').click();
  const form = page.locator('#product-editor-form');
  await form.locator('[name=title]').fill(title);
  await form.locator('#product-files').setInputFiles({name: 'dress.png', mimeType: 'image/png', buffer: png()});
  await expect(form.locator('[data-editor-asset]')).toHaveCount(1);
  await form.locator('button[value=active]').click();
  await expect(form).toHaveCount(0);
  const card = page.getByRole('button', {name: 'Edit ' + title, exact: true});
  await expect(card).toBeVisible();
  const productId = await card.getAttribute('data-edit-product');
  const storefront = '/api/v2/storefront/' + seller.shop.slug;
  const anonymous = await playwright.request.newContext({baseURL: catalogue.origin});
  try {
    expect((await anonymous.get(storefront)).status()).toBe(404);
    await page.locator('#publish-website').click();
    await expect.poll(async () => (await anonymous.get(storefront)).status()).toBe(200);
    await card.click();
    await form.locator('[name=title]').fill('Private correction');
    await form.locator('button[value=active]').click();
    await expect(form).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Edit Private correction', exact: true})).toBeVisible();
    await page.context().clearCookies();
    const dressPath = '/v2/s/' + seller.shop.slug + '?product=' + productId;
    await page.goto(dressPath);
    await expect(page.locator('#v2-product-title')).toHaveText(title);
    const href = await page.locator('dialog a[href^="https://wa.me/"]').first().getAttribute('href');
    const link = new URL(href);
    expect(link.pathname).toBe('/' + number);
    expect(link.searchParams.get('text')).toContain(title);
    expect(link.searchParams.get('text')).toContain(catalogue.origin + dressPath);
    const live = (await (await anonymous.get(storefront)).json()).storefront;
    expect(live.products.map(product => product.title)).toEqual([title]);
    const original = await anonymous.get('/api/v2/media/' + live.products[0].coverAssetId);
    expect(original.status()).toBe(200);
    expect(await original.body()).toEqual(png());
    expect((await anonymous.get(shopPath + '/preview')).status()).toBe(401);
  } finally {
    await anonymous.dispose();
  }
});

test('the last unlinked post on page two becomes one private dress', async ({page, catalogue}) => {
  const seller = await catalogue.account('owner');
  const db = catalogue.runtime.DB;
  const stamp = new Date().toISOString();
  const ids = Array.from({length: 27}, () => randomUUID()).sort();
  await db.batch(ids.map((id, index) => db.prepare(`INSERT INTO v2_sources
    (id,shop_id,provider,external_id,canonical_url,caption,created_at,updated_at)
    VALUES(?,?,'instagram',?,?,?,?,?)`).bind(id, seller.shop.id, 'Post'+index,
      'https://www.instagram.com/p/Fixture'+index+'/', 'Fixture post '+index, stamp, stamp)));
  await db.prepare('INSERT INTO v2_products(id,shop_id,title,created_at,updated_at) VALUES(?,?,?,?,?)')
    .bind(ids[0],seller.shop.id,'Already linked',stamp,stamp).run();
  const last = ids.at(-1);
  const photo = await putAsset(catalogue.runtime, seller.shop.id, {bytes: png(), sourcePostId: last, provenance: 'instagram_original'});
  await db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,0)').bind(last,photo.id).run();
  await signIn(page, seller, seller.shop, 'imports');
  await page.locator('#source-link-filter').selectOption('unlinked');
  await expect(page.locator('#source-summary')).toContainText('26 posts with no linked dress');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator('#source-page-next').click();
  const lastCard = page.locator('[data-source-id="' + last + '"]');
  await lastCard.locator('[data-source-product]').click();
  await expect(page.locator('#product-editor')).toBeVisible();
  await page.locator('#product-editor .close-editor').click();
  await expect(page.locator('#source-summary')).toContainText('25 posts with no linked dress');
  await expect(lastCard).toHaveCount(0);
  await expect(page.locator('#source-page-previous')).toBeDisabled();
  const product = await db.prepare('SELECT status,cover_asset_id FROM v2_products WHERE id=?').bind(last).first();
  expect(product).toMatchObject({status: 'draft', cover_asset_id: photo.id});
  expect(await db.prepare('SELECT COUNT(*) n FROM v2_publications').first()).toMatchObject({n: 0});
  expect(await db.prepare('SELECT COUNT(*) n FROM v2_jobs').first()).toMatchObject({n: 0});
});

test('a viewer can browse the shop without editor controls or write access', async ({page, catalogue}) => {
  const owner = await catalogue.account('owner');
  const viewer = await catalogue.account('viewer');
  await catalogue.runtime.DB.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'viewer',?)")
    .bind(owner.shop.id, viewer.user.id, new Date().toISOString()).run();
  await signIn(page, viewer, owner.shop, 'imports');
  await page.locator('#source-link-filter').selectOption('unlinked');
  await expect(page.locator('#source-summary')).toContainText('0 posts with no linked dress');
  await expect(page.locator('#instagram-import-form')).toHaveCount(0);
  await expect(page.locator('#publish-website')).toBeHidden();
  const shopPath = '/api/v2/shops/' + owner.shop.id;
  const before = await (await page.request.get(shopPath + '/products')).json();
  const denied = await page.request.post('/api/v2/shops/' + owner.shop.id + '/products', {
    headers: {origin: catalogue.origin}, data: {title: 'Forbidden edit'}
  });
  // Both role rejection and the legacy write-time version conflict deny this request.
  expect([403, 409]).toContain(denied.status());
  const after = await (await page.request.get(shopPath + '/products')).json();
  expect(after.products).toEqual([]);
  expect(after).toEqual(before);
  const blockedImport = await page.request.post(shopPath + '/imports', {
    headers: {origin: catalogue.origin}, data: {profileUrl: 'https://www.instagram.com/fixture_shop/', limit: 1, requestId: randomUUID()}
  });
  expect(blockedImport.status()).toBe(403);
  expect(await catalogue.runtime.DB.prepare('SELECT COUNT(*) n FROM v2_jobs').first()).toMatchObject({n: 0});
});
