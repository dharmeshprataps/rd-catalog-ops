import {test, expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {handleStorefrontRequest} from '../../../platform/backend/storefront-bff.mjs';
import {png} from '../../tests/media-fixtures.mjs';

const demo = {
  seller:{name:'Sample studio',handle:'sample',whatsappNumber:'12025550123'},
  products:['Rose','Teal'].map(title=>({id:title.toLowerCase(),title,photos:[{filename:'cover.png'}]}))
};
const origin = 'https://catalogue.example';

test('public sample cards and featured image open the correct example measurements', async ({page}, info) => {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/api/storefront/v1/demo') {
      const response = await handleStorefrontRequest(new Request(url), {}, {demoCatalogue:demo});
      return route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
    }
    if (url.pathname === '/media/cover.png') return route.fulfill({contentType:'image/png',body:png()});
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!['index.html','app.js','contract.js','metrics.js','styles.css'].includes(file)) return route.abort();
    const body = await readFile(new URL('../../../preview/'+file, import.meta.url));
    return route.fulfill({contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html',body});
  });
  await page.goto(origin);
  const activate = locator => info.project.name.startsWith('mobile') ? locator.tap() : locator.click();
  const close = page.locator('#dialog-close');
  for (const [id, selector] of [['rose','h3'],['teal','.product-body .price'],['teal','.cover-button']]) {
    const card = page.locator('[data-product-id="'+id+'"]');
    await activate(card.locator(selector));
    await expect(page.locator('#dialog-title')).toHaveText(id==='rose'?'Rose':'Teal');
    await expect(page.locator('.measurement-section')).toContainText('Example measurements');
    const values = await page.locator('.measurement-grid dd').allTextContents();
    expect(values).toHaveLength(6);
    expect(values.every(v=>/^\d+(\.\d+)? in$/.test(v))).toBe(true);
    await activate(close);
  }
  await page.locator('.hero-product-target').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#dialog-title')).toHaveText('Rose');
  await page.keyboard.press('Escape');
  await expect(page.locator('.hero-product-target')).toBeFocused();
  // Prevent external navigation while preserving the anchor's real click and bubbling.
  const enquiry = page.locator('[data-product-id="teal"] .product-card-enquiry');
  expect(new URL(await enquiry.getAttribute('href')).searchParams.get('text')).toContain('Teal');
  await enquiry.evaluate(el=>el.addEventListener('click',e=>e.preventDefault(),{once:true}));
  await activate(enquiry);
  await expect(page.locator('#product-dialog')).toBeHidden();
  await page.goto(origin+'/#teal');
  await expect(page.locator('#dialog-title')).toHaveText('Teal');
});
