import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, expect, signIn} from '../fixtures.mjs';
import {png} from '../../tests/media-fixtures.mjs';
import {putAsset} from '../../server/media.mjs';

async function syntheticClip() {
  const directory = await mkdtemp(join(tmpdir(), 'catalogue-reel-'));
  try {
    const file = join(directory, 'pattern.mp4');
    execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i',
      'testsrc2=size=96x96:rate=10:duration=1', '-c:v', 'libvpx-vp9', '-threads', '1', file]);
    return await readFile(file);
  } finally {
    await rm(directory, {recursive:true, force:true});
  }
}

async function play(video) {
  await video.evaluate(async element => {
    element.muted = true;
    await element.play();
  });
  await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(0);
}

test('real storefront Reel playback counts once per dress and excludes preview and member plays', async ({page,catalogue}) => {
  const owner = await catalogue.account('owner');
  const {shop} = owner;
  const shopPath = '/api/v2/shops/' + shop.id;
  const headers = {origin:catalogue.origin};
  await signIn(page, owner);
  const patch = await page.request.patch(shopPath, {headers, data:{expectedVersion:shop.draftVersion,whatsappNumber:'12025550123'}});
  expect(patch.status()).toBe(200);
  const cover = await putAsset(catalogue.runtime,shop.id,{bytes:png()});
  const clip = await putAsset(catalogue.runtime,shop.id,{bytes:await syntheticClip()});
  // This journey starts after worker validation. The browser still has to decode and play the original.
  await catalogue.runtime.DB.prepare("UPDATE v2_assets SET validation_status='ready' WHERE id=?").bind(clip.id).run();
  const dresses = [];
  for (const title of ['Rose lehenga','Indigo lehenga']) {
    const saved = await page.request.post(shopPath+'/products', {headers,data:{title,status:'active',coverAssetId:cover.id,
      media:[{assetId:cover.id},{assetId:clip.id}]}});
    expect(saved.status()).toBe(201);
    dresses.push((await saved.json()).product);
  }
  const [rose,indigo] = dresses;
  const current = (await (await page.request.get(shopPath)).json()).shop;
  const published = await page.request.post(shopPath+'/publish', {headers,data:{expectedVersion:current.draftVersion}});
  expect(published.status()).toBe(200);

  const reelRequests = [];
  const eventPath = '/api/v2/storefront/'+shop.slug+'/events';
  const isMetric = req => new URL(req.url()).pathname === eventPath && req.method() === 'POST';
  page.on('request', req => {
    if (isMetric(req) && req.postDataJSON().type === 'reel_play') reelRequests.push(req.postDataJSON().productId);
  });
  const inline = dress => page.locator('[data-reel-product="'+dress.id+'"] video');
  const checkPlay = async (video, dress, recorded) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => isMetric(r.request()) && r.request().postDataJSON().type === 'reel_play'),
      play(video)
    ]);
    expect(response.request().postDataJSON().productId).toBe(dress.id);
    expect(response.status()).toBe(200);
    expect((await response.json()).recorded).toBe(recorded);
  };
  const storefront = '/v2/s/'+shop.slug;
  await page.reload();
  await page.locator('#preview-saved').click();
  await play(page.locator('#full-website-preview [data-reel-product="'+rose.id+'"] video'));
  expect(reelRequests).toEqual([]);
  await page.goto(storefront);
  await checkPlay(inline(rose), rose, false);
  await page.context().clearCookies();
  const [visit] = await Promise.all([
    page.waitForResponse(r => isMetric(r.request()) && r.request().postDataJSON().type === 'page_view'),
    page.goto(storefront)
  ]);
  await visit.finished();
  await checkPlay(inline(rose), rose, true);
  await checkPlay(inline(indigo), indigo, true);
  await page.locator('[data-reel-product="'+rose.id+'"] button').click();
  await checkPlay(page.locator('dialog video'), rose, false);
  expect(reelRequests).toEqual([rose.id, rose.id, indigo.id, rose.id]);

  await signIn(page, owner, shop, 'settings');
  for (const dress of dresses) {
    await expect(page.locator('[data-dress-insight="'+dress.id+'"] [data-metric="reelPlays"]')).toHaveText('1');
  }
  const insights = await (await page.request.get(shopPath+'/insights')).json();
  expect(insights.summary.reelPlays).toBe(2);
});
