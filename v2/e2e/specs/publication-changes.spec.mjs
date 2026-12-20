import {test, expect, signIn} from '../fixtures.mjs';
import {putAsset} from '../../server/media.mjs';
import {png} from '../../tests/media-fixtures.mjs';

test('a seller sees which shared dress a replacement will remove before publishing', async ({page, catalogue, playwright}) => {
  const owner = await catalogue.account('owner');
  await signIn(page, owner);
  const shopPath = '/api/v2/shops/' + owner.shop.id;
  const headers = {origin: catalogue.origin};
  const settings = await page.request.patch(shopPath, {
    headers, data: {expectedVersion: owner.shop.draftVersion, whatsappNumber: '12025550123'}
  });
  expect(settings.status()).toBe(200);
  const makeDress = async (title, colour) => {
    const photo = await putAsset(catalogue.runtime, owner.shop.id, {bytes: png({colour})});
    const saved = await page.request.post(shopPath + '/products', {
      headers, data: {title, status: 'active', media: [{assetId: photo.id}], coverAssetId: photo.id}
    });
    expect(saved.status()).toBe(201);
    return (await saved.json()).product;
  };
  const original = await makeDress('Marigold lehenga', 80);
  const anonymous = await playwright.request.newContext({baseURL: catalogue.origin});
  const storefront = '/api/v2/storefront/' + owner.shop.slug;
  const publicIds = async () => {
    const live = await anonymous.get(storefront);
    if (live.status() === 404) return [];
    expect(live.status()).toBe(200);
    return (await live.json()).storefront.products.map(p => p.id);
  };
  try {
    await page.goto('/v2/seller/' + owner.shop.slug + '?view=website');
    const comparison = page.locator('#publication-changes');
    const added = comparison.locator('[data-publication-added]');
    const removed = comparison.locator('[data-publication-removed]');
    await expect(added).toContainText(original.title);
    expect((await anonymous.get(storefront)).status()).toBe(404);
    await page.locator('#publish-website').click();
    await expect.poll(publicIds).toEqual([original.id]);
    await expect(comparison).toContainText('Same dresses');

    const archive = await page.request.patch(shopPath + '/products/' + original.id, {
      headers, data: {expectedVersion: original.version, title: 'Private archive note', status: 'archived'}
    });
    expect(archive.status()).toBe(200);
    const replacement = await makeDress('Indigo lehenga', 165);
    // An edit in another session must refresh a comparison the seller already saw.
    await page.locator('#publish-website').click();
    await expect(added).toContainText(replacement.title);
    await expect(removed).toContainText(original.title);
    expect(await publicIds()).toEqual([original.id]);

    await page.route('**' + shopPath + '/publication-changes', route => route.fulfill({
      status: 503, json: {error: {code: 'unavailable', message: 'Temporary comparison outage'}}
    }), {times: 1});
    await comparison.getByRole('button', {name: 'Refresh comparison'}).click();
    await comparison.getByRole('button', {name: 'Retry comparison'}).click();
    await expect(added).toContainText(replacement.title);
    await expect(removed).toContainText(original.title);
    await expect(comparison).not.toContainText('Private archive note');
    expect(await comparison.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await publicIds()).toEqual([original.id]);

    await page.locator('#publish-website').click();
    await expect.poll(publicIds).toEqual([replacement.id]);
    await expect(comparison).toContainText('Same dresses');
  } finally {
    await anonymous.dispose();
  }
});
