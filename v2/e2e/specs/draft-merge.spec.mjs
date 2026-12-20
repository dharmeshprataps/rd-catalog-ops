import {randomUUID} from 'node:crypto';
import {test, expect, signIn} from '../fixtures.mjs';
import {png} from '../../tests/media-fixtures.mjs';
import {putAsset} from '../../server/media.mjs';

test('a seller previews two private dresses and recovers a completed combination after losing the reply', async ({page, catalogue}) => {
  const owner = await catalogue.account('owner');
  const {DB} = catalogue.runtime;
  const now = new Date().toISOString();
  const keep = randomUUID();
  const duplicate = randomUUID();
  const shop = owner.shop.id;
  const front = await putAsset(catalogue.runtime, shop, {bytes: png({colour: 120}), provenance: 'seller_upload'});
  const back = await putAsset(catalogue.runtime, shop, {bytes: png({colour: 210}), provenance: 'seller_upload'});
  for (const [id, title, asset, alt] of [
    [keep, 'Indigo bridal dress', front, 'Front embroidery'],
    [duplicate, 'Back of indigo dress', back, 'Back ties']
  ]) {
    await DB.prepare('INSERT INTO v2_products(id,shop_id,title,cover_asset_id,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .bind(id, shop, title, asset.id, now, now).run();
    await DB.prepare('INSERT INTO v2_product_media(product_id,asset_id,position,alt_text) VALUES(?,?,0,?)')
      .bind(id, asset.id, alt).run();
  }
  const drafts = async () => (await DB.prepare('SELECT COUNT(*) n FROM v2_products WHERE status=\'draft\'').first()).n;
  await signIn(page, owner);
  await page.locator('[data-merge-draft="' + keep + '"]').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Dress to archive').selectOption(duplicate);
  await dialog.getByRole('button', {name: 'Preview combination'}).click();
  const confirm = dialog.getByRole('button', {name: 'Confirm combination'});
  await expect(confirm).toBeEnabled();
  await expect(dialog).toContainText('Indigo bridal dress');
  await expect(dialog).toContainText('Back of indigo dress');
  expect(await drafts()).toBe(2);
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);

  // Forward the first write, then drop only its response so the browser cannot tell it succeeded.
  const endpoint = '**/api/v2/shops/' + shop + '/product-merges';
  const commands = [];
  await page.route(endpoint, async route => {
    commands.push(route.request().postDataJSON());
    if (commands.length > 1) return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort('failed');
  });
  await confirm.click();
  await expect.poll(drafts).toBe(1);
  await page.reload();
  await page.getByRole('button', {name: 'Check previous combination'}).click();
  await page.getByRole('button', {name: 'Retry same combination'}).click();
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[1]).toEqual(commands[0]);
  await expect(page.locator('#recover-draft-merge')).toBeHidden();
  await expect(page.getByRole('button', {name: 'Edit Indigo bridal dress', exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Archived', exact: true}).click();
  await expect(page.getByRole('button', {name: 'Edit Back of indigo dress', exact: true})).toBeVisible();
  const kept = (await (await page.request.get('/api/v2/shops/' + shop + '/products/' + keep)).json()).product;
  expect(kept.coverAssetId).toBe(front.id);
  expect(kept.media.map(m => [m.id, m.altText])).toEqual([[front.id, 'Front embroidery'], [back.id, 'Back ties']]);
  expect((await page.request.get('/api/v2/storefront/' + owner.shop.slug)).status()).toBe(404);
  expect((await DB.prepare('SELECT COUNT(*) n FROM v2_publications').first()).n).toBe(0);
});
