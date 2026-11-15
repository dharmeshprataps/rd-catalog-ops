import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_INSTAGRAM_RUNTIME } from './lib/instagram.mjs';

const runtime = process.env.PREVIEW_PLAYWRIGHT_PATH || path.join(DEFAULT_INSTAGRAM_RUNTIME, 'node_modules', 'playwright', 'index.mjs');
const { chromium } = await import(pathToFileURL(runtime));
const baseURL = process.env.PREVIEW_BASE_URL || 'http://127.0.0.1:4182';
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseURL).hostname), 'PREVIEW_BASE_URL must point to a local preview.');
const proofDirectory = path.resolve(process.env.PREVIEW_PROOF_DIR || fileURLToPath(new URL('../workspace/ui-proof', import.meta.url)));
const executablePath = process.env.PREVIEW_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
await mkdir(proofDirectory, { recursive: true });

const browser = await chromium.launch({ executablePath, headless: true });
const results = [];
const violations = [];
let demoReadModel;
try {
  for (const size of [{ name: 'desktop', width: 1440, height: 1100 }, { name: 'mobile', width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, reducedMotion: 'reduce', isMobile: size.name === 'mobile', hasTouch: size.name === 'mobile' });
    await context.addInitScript(() => {
      const create = URL.createObjectURL.bind(URL);
      const revoke = URL.revokeObjectURL.bind(URL);
      window.__previewLiveUrls = new Set();
      URL.createObjectURL = blob => {
        const url = create(blob);
        window.__previewLiveUrls.add(url);
        return url;
      };
      URL.revokeObjectURL = url => {
        window.__previewLiveUrls.delete(url);
        revoke(url);
      };
    });
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const requests = [];
    const badResponses = [];
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push({ message: message.text(), location: message.location() }); });
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', request => {
      requests.push({ method: request.method(), url: request.url(), resourceType: request.resourceType() });
      if (!['GET', 'HEAD'].includes(request.method())) violations.push(`${size.name}: mutation ${request.method()} ${request.url()}`);
      const url = new URL(request.url());
      if (url.origin !== new URL(baseURL).origin || (/\/api(?:\/|$)/.test(url.pathname) && url.pathname !== '/api/storefront/v1/demo') || /\/catalogue\.json$/.test(url.pathname)) violations.push(`${size.name}: unexpected endpoint ${request.url()}`);
    });
    page.on('response', response => { if (response.status() >= 400) badResponses.push({ status: response.status(), url: response.url() }); });
    await page.goto(baseURL, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('#shop-grid')?.getAttribute('aria-busy') === 'false');
    const catalogue = await page.evaluate(async () => (await fetch('/api/storefront/v1/demo')).json());
    assert.equal(catalogue.schemaVersion, 1, 'Expected the versioned storefront read model');
    assert.equal(catalogue.mode, 'demo', 'The root URL must stay in demo mode');
    demoReadModel = catalogue;
    const products = catalogue.products;
    assert.equal(products.length, 7, 'Expected seven exported products');
    assert.equal(await page.locator('.product-card').count(), 7, `${size.name}: seven product cards`);
    assert.equal(await page.locator('input[type="file"]').count(), 0, 'The public preview must not contain a file input');
    assert.equal(await page.locator('#hero-product-count').textContent(), '7 looks · 9 reel references');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${size.name}: page overflow`);
    const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let position = 0; position < pageHeight; position += Math.floor(size.height * 0.75)) {
      await page.evaluate(y => scrollTo(0, y), position);
      await page.waitForTimeout(80);
    }
    await page.waitForFunction(() => [...document.querySelectorAll('#shop-grid img')].every(image => image.complete && image.naturalWidth > 0));
    await page.evaluate(() => scrollTo(0, 0));
    const screenshot = path.resolve(proofDirectory, `hosted-preview-${size.name}.png`);
    await page.screenshot({ path: screenshot, fullPage: true });

    const query = 'architectural';
    const expectedMatches = products.filter(product => [product.title, ...Object.values(product.design || {})].flat().join(' ').toLowerCase().includes(query)).length;
    await page.locator('#shop-search').fill(query);
    assert.equal(await page.locator('.product-card').count(), expectedMatches, `${size.name}: search match count`);
    await page.locator('#shop-search').fill('no-match-qa-zxy');
    assert.equal(await page.locator('.product-card').count(), 0, `${size.name}: empty search`);
    assert.equal(await page.locator('#empty-state').isVisible(), true);
    await page.locator('#clear-filters').click();
    assert.equal(await page.locator('.product-card').count(), 7);
    const firstColour = products[0].design.colour;
    await page.locator('#colour-filter').selectOption(firstColour);
    assert.equal(await page.locator('.product-card').count(), products.filter(product => product.design.colour === firstColour).length, `${size.name}: colour filter`);
    await page.locator('#colour-filter').selectOption('');
    await page.locator('#video-filter').check();
    assert.equal(await page.locator('.product-card').count(), 7, `${size.name}: reel filter`);
    await page.locator('#video-filter').uncheck();

    let reelReferences = 0;
    const playback = [];
    for (const product of products) {
      const cover = page.locator(`.product-card[data-product-id="${product.id}"] .cover-button`);
      await cover.click();
      assert.equal(await page.locator('#product-modal').isVisible(), true);
      assert.equal(await page.locator('#dialog-title').textContent(), product.title);
      assert.equal(await page.locator('.reel-selector button').count(), product.reels.length);
      assert.equal(await page.locator('.photo-thumbnails button').count(), product.photos.length);
      assert.equal(await page.locator('.uncertainty-panel').isVisible(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#product-dialog').scrollWidth <= document.querySelector('#product-dialog').clientWidth), true, `${size.name}: modal overflow`);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'dialog-close', `${size.name}: initial modal focus`);
      await page.locator('#dialog-close').press('Shift+Tab');
      assert.equal(await page.evaluate(() => document.querySelector('#product-dialog').contains(document.activeElement)), true, `${size.name}: focus trapped`);
      await page.locator('#dialog-close').focus();
      for (let index = 0; index < product.reels.length; index += 1) {
        if (index > 0) await page.locator('.reel-selector button').nth(index).click();
        assert.equal(await page.locator('.mixed-notice').isVisible(), product.reels[index].mixedProducts, `${size.name}: mixed look warning`);
        const video = page.locator('.reel-player video');
        await video.evaluate(element => { element.muted = true; });
        await page.locator('.reel-play').click();
        await page.waitForFunction(() => {
          const video = document.querySelector('.reel-player video');
          return video && video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0;
        }, null, { timeout: 20000 });
        await page.waitForFunction(() => {
          const video = document.querySelector('.reel-player video');
          return video && !video.paused && video.currentTime > 0.2;
        }, null, { timeout: 15000 });
        assert.equal(await video.evaluate(element => element.currentSrc.startsWith('blob:')), true, `${size.name}: browser-local reel buffer`);
        const advanced = await video.evaluate(element => element.currentTime);
        await page.locator('.reel-play').click();
        await page.waitForFunction(() => document.querySelector('.reel-player video')?.paused === true && document.querySelector('.reel-play')?.textContent === 'Play reel');
        assert.equal(await page.locator('.reel-play').textContent(), 'Play reel');
        const seek = await video.evaluate(async element => {
          const target = element.duration / 2;
          await new Promise((resolveSeek, reject) => {
            const timer = setTimeout(() => reject(new Error('Seek timed out')), 10000);
            element.addEventListener('seeked', () => { clearTimeout(timer); resolveSeek(); }, { once: true });
            element.currentTime = target;
          });
          return { target, current: element.currentTime, duration: element.duration, paused: element.paused, controls: element.controls };
        });
        assert.equal(seek.controls, true, 'Native playback controls must be enabled');
        assert.equal(seek.paused, true, 'Seeking after pause should stay paused');
        assert.ok(Math.abs(seek.current - seek.target) < 0.25, `${size.name}: seek position`);
        await page.waitForFunction(target => {
          const video = document.querySelector('.reel-player video');
          return video && !video.seeking && Math.abs(video.currentTime - target) < 0.25;
        }, seek.target);
        await page.locator('.reel-play').click();
        await page.waitForFunction(target => {
          const video = document.querySelector('.reel-player video');
          return video && !video.paused && video.currentTime > target + 0.2;
        }, seek.target, { timeout: 15000 });
        await page.locator('.reel-play').click();
        await page.waitForFunction(() => document.querySelector('.reel-player video')?.paused === true && document.querySelector('.reel-play')?.textContent === 'Play reel');
        assert.equal(await page.locator('.reel-error').isVisible(), false, `${size.name}: no video error`);
        playback.push({ product: product.id, reel: index + 1, advanced: Number(advanced.toFixed(2)), seek: Number(seek.current.toFixed(2)), duration: Number(seek.duration.toFixed(2)), mixedProducts: product.reels[index].mixedProducts });
        reelReferences += 1;
      }
      if (product.photos.length > 1) {
        await page.locator('.photo-thumbnails button').nth(1).click();
        assert.match(await page.locator('.photo-count').textContent(), /^Photo 2 of /);
      }
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#product-modal').isVisible(), false, `${size.name}: Escape closes modal`);
      assert.equal(await cover.evaluate(element => document.activeElement === element), true, `${size.name}: focus returns to product`);
    }
    assert.equal(reelReferences, 9);
    assert.equal(await page.evaluate(() => window.__previewLiveUrls.size), 0, `${size.name}: every video URL is revoked on close/switch`);
    const delayedVideo = async route => {
      await new Promise(resolveDelay => setTimeout(resolveDelay, 600));
      try { await route.continue(); } catch { /* The selected request may already be cancelled. */ }
    };
    await page.route('**/media/*.mp4', delayedVideo);
    const closeCover = page.locator(`.product-card[data-product-id="${products[0].id}"] .cover-button`);
    await closeCover.click();
    await Promise.all([page.waitForRequest(request => /\/media\/[^/]+\.mp4$/.test(new URL(request.url()).pathname)), page.locator('.reel-play').click()]);
    assert.equal(await page.locator('.reel-play').isDisabled(), true, `${size.name}: delayed video shows loading`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(750);
    assert.equal(await page.locator('#product-modal').isVisible(), false, `${size.name}: close during download stays closed`);
    assert.equal(await closeCover.evaluate(element => document.activeElement === element), true, `${size.name}: delayed close restores focus`);
    const multiReel = products.find(product => product.reels.length > 1);
    await page.locator(`.product-card[data-product-id="${multiReel.id}"] .cover-button`).click();
    await Promise.all([page.waitForRequest(request => /\/media\/[^/]+\.mp4$/.test(new URL(request.url()).pathname)), page.locator('.reel-play').click()]);
    await page.locator('.reel-selector button').nth(1).click();
    await page.waitForTimeout(750);
    assert.equal(await page.locator('.reel-selector button').nth(1).getAttribute('aria-pressed'), 'true', `${size.name}: delayed first reel cannot replace selection`);
    assert.equal(await page.locator('.reel-play').isEnabled(), true, `${size.name}: switching restores Play`);
    assert.equal(await page.locator('.reel-play').textContent(), 'Play reel');
    assert.equal(await page.locator('.reel-error').isVisible(), false, `${size.name}: cancellation does not show an error`);
    assert.equal(await page.evaluate(() => window.__previewLiveUrls.size), 0, `${size.name}: cancelled loads create no orphan video URLs`);
    await page.keyboard.press('Escape');
    await page.unroute('**/media/*.mp4', delayedVideo);
    results.push({ viewport: size.name, width: size.width, products: 7, reelReferences, screenshot, search: 'passed', filters: 'passed', cancelledDownloadClose: 'passed', cancelledDownloadSwitch: 'passed', objectUrlCleanup: 'passed', overflow: false, consoleErrors, pageErrors, badResponses, mutationRequests: requests.filter(request => !['GET', 'HEAD'].includes(request.method)).length, externalRequests: requests.filter(request => new URL(request.url).origin !== new URL(baseURL).origin).length, playback });
    console.log(JSON.stringify({ completed: size.name, reelReferences, screenshot }));
    await context.close();
  }
  const contractCases = [
    ['unknown version', data => { data.schemaVersion = 2; }],
    ['server switched URL mode', data => { data.mode = 'shop'; }],
    ['server layout blocks', data => { data.blocks = [{ html: '<h1>Server layout</h1>' }]; }],
    ['server shop styles', data => { data.shop.css = 'body{display:none}'; }],
    ['invalid product type', data => { data.products[0].title = { html: '<h1>Bad</h1>' }; }],
    ['unsafe media', data => { data.products[0].photos = [{ filename: '../private.jpg' }]; }],
    ['demo generation capability', data => { data.capabilities.tryOn.available = true; }],
  ];
  for (const [name, change] of contractCases) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    const requests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => requests.push(request.url()));
    const malformed = structuredClone(demoReadModel);
    malformed.shop.name = 'UNVALIDATED SHOP NAME';
    change(malformed);
    await page.route('**/api/storefront/v1/demo', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(malformed) }));
    await page.goto(baseURL, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('#shop-grid')?.getAttribute('aria-busy') === 'false');
    assert.equal(await page.locator('#load-error').isVisible(), true, `${name}: fail closed`);
    assert.equal(await page.locator('.product-card').count(), 0, `${name}: no partial rendering`);
    assert.equal(await page.locator('input[type="file"]').count(), 0, `${name}: no generation controls`);
    assert.equal(await page.locator('body').textContent().then(value => value.includes('UNVALIDATED SHOP NAME')), false, `${name}: validate before rendering server data`);
    assert.equal(requests.some(value => /\/catalogue\.json(?:\?|$)|\/api\/platform\/(?:shop|tryon\/config)/.test(value)), false, `${name}: no legacy fallback`);
    assert.deepEqual(errors, [], `${name}: no uncaught errors`);
    await context.close();
  }
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const literal = structuredClone(demoReadModel);
    const title = '<img src="https://invalid.example/payload" onerror="alert(1)">';
    literal.products[0].title = title;
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    await page.route('**/api/storefront/v1/demo', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(literal) }));
    await page.goto(baseURL, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('#shop-grid')?.getAttribute('aria-busy') === 'false');
    assert.equal(await page.locator('.product-card h3').first().textContent(), title, 'Product text is literal, never HTML');
    assert.equal(requests.some(value => value.includes('invalid.example')), false, 'Text cannot introduce resource requests');
    await context.close();
  }
  assert.deepEqual(violations, [], 'The public preview made unexpected network requests');
  for (const result of results) {
    assert.deepEqual(result.pageErrors, [], `${result.viewport}: JavaScript errors`);
    assert.deepEqual(result.consoleErrors, [], `${result.viewport}: console errors`);
    assert.deepEqual(result.badResponses, [], `${result.viewport}: failed resource responses`);
  }
  console.log(JSON.stringify({ passed: true, results, schemaGuards: contractCases.map(([name]) => name), literalTextRendering: true }, null, 2));
} finally {
  await browser.close();
}
