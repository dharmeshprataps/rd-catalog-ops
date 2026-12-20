import {test, expect, signIn} from '../fixtures.mjs';
import {putAsset} from '../../server/media.mjs';
import {png} from '../../tests/media-fixtures.mjs';

test('a seller sees shopper interest by dress and can still identify activity after archiving', async ({page, catalogue}) => {
  const seller = await catalogue.account('owner');
  const shop = seller.shop;
  const shopPath = '/api/v2/shops/' + shop.id;
  const headers = {origin: catalogue.origin};
  await signIn(page, seller, shop, 'settings');
  const panel = page.locator('#dress-insights');
  await expect(panel).toContainText('No dress activity recorded in the last 30 days.');
  const settings = await page.request.patch(shopPath, {
    headers, data: {expectedVersion: shop.draftVersion, whatsappNumber: '12025550123'}
  });
  expect(settings.status()).toBe(200);
  const photo = await putAsset(catalogue.runtime, shop.id, {bytes: png()});
  const create = async title => {
    const response = await page.request.post(shopPath + '/products', {
      headers, data: {title, status:'active', media:[{assetId:photo.id}], coverAssetId:photo.id}
    });
    expect(response.status()).toBe(201);
    return (await response.json()).product;
  };
  const lavender = await create('Lavender bridal lehenga');
  const rose = await create('Rose bridal lehenga');
  const publish = async () => {
    const current = (await (await page.request.get(shopPath)).json()).shop;
    const result = await page.request.post(shopPath + '/publish', {headers, data:{expectedVersion: current.draftVersion}});
    expect(result.status()).toBe(200);
  };
  await publish();

  await page.context().clearCookies();
  const event = (type, productId) => page.waitForResponse(r => {
    if (!r.url().endsWith('/events') || r.request().method() !== 'POST') return false;
    const data = r.request().postDataJSON();
    return data.type === type && data.productId === productId;
  });
  for (const dress of [lavender, rose]) {
    const [view] = await Promise.all([
      event('product_view', dress.id),
      page.goto('/v2/s/' + shop.slug + '?product=' + dress.id)
    ]);
    expect(view.status()).toBe(200);
    expect((await view.json()).recorded).toBe(true);
  }
  const enquiry = page.locator('dialog [data-detail-whatsapp]');
  // Keep the real click handler and analytics request, without opening WhatsApp.
  await enquiry.evaluate(link => link.addEventListener('click', e => e.preventDefault(), {once:true}));
  const [tap] = await Promise.all([event('whatsapp_click', rose.id), enquiry.click()]);
  expect((await tap.json()).recorded).toBe(true);
  await signIn(page, seller, shop, 'settings');
  const rows = panel.locator('[data-dress-insight]');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(rose.title);
  await expect(rows.nth(1)).toContainText(lavender.title);
  await expect(rows.nth(0).locator('[data-metric=whatsappTaps]')).toHaveText('1');
  await expect(rows.nth(0).locator('[data-metric=productOpens]')).toHaveText('1');
  await expect(rows.nth(0).locator('[data-metric=reelPlays]')).toHaveText('0');
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

  const archive = await page.request.patch(shopPath + '/products/' + rose.id, {
    headers, data:{expectedVersion:rose.version, status:'archived'}
  });
  expect(archive.status()).toBe(200);
  await publish();
  await page.route('**' + shopPath + '/insights', route => route.fulfill({
    status:503, json:{error:{code:'unavailable',message:'Temporary outage'}}
  }), {times:1});
  await page.reload();
  await expect(panel).toContainText('Dress activity is unavailable.');
  await expect(panel).not.toContainText('No dress activity');
  await page.getByRole('button',{name:'Retry insights'}).click();
  await expect(rows.nth(0)).toContainText(rose.title);
  await expect(rows.nth(0)).toContainText('Previously published');
  await expect(rows.nth(0).locator('a')).toHaveCount(0);
});
