// Exercise the pilot handover against a fresh isolated v2 database and object store.
import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm, realpath} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {auditRetainedSample} from './audit-retained-sample.mjs';
import {validateLocalVideo} from './lib/instagram.mjs';
import {localRuntime} from '../v2/dev/runtime.mjs';
import {publishedEntry} from '../v2/server/catalogue-entry.mjs';
import {handleV2} from '../v2/server/app.mjs';
import {importRetainedGarment} from '../v2/migrations/retained-garment.mjs';

const root = await realpath(process.cwd());
const manifest = await auditRetainedSample(root);
const sampleDir = path.join(root, 'workspace/sites/approved-sample-assets/dist');
const catalogue = JSON.parse(await readFile(path.join(sampleDir, 'catalogue.json')));
const directory = await mkdtemp(path.join(tmpdir(), 'catalogue-handover-'));
const env = await localRuntime(directory);
try {
  const origin = 'https://rehearsal.invalid';
  let cookie = '';
  // Requests run entirely in-process; the real worker and hosted database are never contacted.
  async function request(endpoint, {method='GET', data, operator=false, anonymous=false, status=200} = {}) {
    const headers = new Headers({origin});
    if (operator) headers.set('authorization', 'Bearer ' + env.CATALOG_V2_WORKER_SECRET);
    else if (!anonymous && cookie) headers.set('cookie', cookie);
    let body = data;
    if (data !== undefined && !(data instanceof FormData)) {
      headers.set('content-type', 'application/json');
      body = JSON.stringify(data);
    }
    const response = await handleV2(new Request(origin + '/api/v2/' + endpoint, {method, headers, body}), env);
    const payload = await response.json();
    assert.equal(response.status, status, endpoint + ' ' + (payload.error?.code || ''));
    if (endpoint === 'auth/signup') cookie = response.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    return payload;
  }
  const identity = await request('auth/signup', {method:'POST', status:201, data:{
    email:'handover@example.test', password:randomBytes(24).toString('hex'), shopName:'Rehearsal shop'
  }});
  const shopId = identity.shop.id;
  const seller = (action, options) => request('shops/' + shopId + '/' + action, options);
  const operator = (action, data, status=200) => request('operator/' + action, {method:'POST', data, operator:true, status});
  const queued = await seller('imports', {method:'POST', status:201, data:{
    profileUrl:'https://www.instagram.com/prateekandchander/', limit:manifest.sources.length, requestId:randomUUID()
  }});
  const {job} = await operator('jobs/claim', {kinds:['instagram_import']});
  assert.equal(job.id, queued.job.id);
  const jobAction = (action, data, status) => operator('jobs/' + job.id + '/' + action, data, status);
  const leaseToken = job.leaseToken;
  for (const src of manifest.sources) {
    const post = {leaseToken, externalId:src.id.slice(3), url:src.url, caption:'',
      metadata:{sourceVerification:'verified-local-source'}, assetIds:[]};
    const {source} = await jobAction('source', post);
    const photoRefs = manifest.products.flatMap(p => p.photos).filter(p => p.sourceId === src.id);
    const proof = await validateLocalVideo(path.join(sampleDir, 'media', src.sampleVideo));
    const files = new Map(photoRefs.map(p => [p.filename, {sourceUrl:src.url, sourceVerification:'verified-local-source'}]));
    files.set(src.sampleVideo, {verified:true, verification:proof.verification, sha256:src.videoSha256,
      width:proof.width, height:proof.height, durationMs:Math.round(proof.durationSeconds*1000), frameCount:proof.frameCount});
    for (const [filename, quality] of files) {
      const bytes = await readFile(path.join(sampleDir, 'media', filename));
      const form = new FormData();
      for (const [k, v] of Object.entries({leaseToken, sourceId:source.id, provenance:'instagram_original', quality:JSON.stringify(quality)})) form.set(k, v);
      form.set('file', new Blob([bytes]), filename);
      const {asset} = await jobAction('assets', form, 201);
      assert.equal(asset.validationStatus, 'ready');
      post.assetIds.push(asset.id);
    }
    await jobAction('source', post);
  }
  await jobAction('complete', {leaseToken, result:{saved:manifest.sources.length, usable:manifest.sources.length}});
  const context = {shopId, accountId:identity.user.id};
  const garments = manifest.products.map(product => {
    const look = catalogue.products.find(p => p.id === product.sampleId);
    const sources = manifest.sources.filter(s => product.sourceUnitIds.some(unit => unit.startsWith(s.id + ':')));
    return {sampleId:product.sampleId, requestId:product.requestId, title:look.title, measurementNotes:look.design.silhouette || '',
      description:look.design.silhouette ? 'Inferred from the source image: ' + look.design.silhouette : '',
      sources:sources.map(s => ({shortcode:s.id.slice(3), videoHash:s.videoSha256,
        units:product.sourceUnitIds.filter(unit => unit.startsWith(s.id + ':')).map(unit => Number(unit.split(':')[1]))})),
      photos:product.photos.map(p => ({shortcode:p.sourceId.slice(3), hash:p.sha256, sharedPost:p.sharedPost}))};
  });
  // An interruption on the final receipt write must leave no half-created product or source link.
  await env.DB.prepare("CREATE TRIGGER rehearsal_interrupt BEFORE INSERT ON v2_events WHEN NEW.type='retained_sample_garment' BEGIN SELECT RAISE(ABORT,'simulated interruption'); END").run();
  const beforeFailure = (await seller('products')).draftVersion;
  await assert.rejects(importRetainedGarment(env, context, garments[0]), /simulated interruption/);
  const afterFailure = await seller('products');
  assert.equal(afterFailure.products.length, 0);
  assert.equal(afterFailure.draftVersion, beforeFailure);
  await env.DB.prepare('DROP TRIGGER rehearsal_interrupt').run();
  const firstCalls = await Promise.all([importRetainedGarment(env, context, garments[0]), importRetainedGarment(env, context, garments[0])]);
  assert.equal(firstCalls[0].productId, firstCalls[1].productId);
  assert.deepEqual(firstCalls.map(r => r.reused).sort(), [false, true]);
  const receipts = [firstCalls[0]];
  for (const garment of garments.slice(1)) receipts.push(await importRetainedGarment(env, context, garment));
  const listed = (await seller('products')).products;
  assert.equal(listed.length, 7);
  assert.equal(listed.filter(p => p.coverAssetId).length, 5);
  assert.ok(listed.every(p => p.status === 'draft' && p.priceMinor === null && !p.sizes.length));
  assert.equal(new Set(receipts.map(r => r.productId)).size, 7);
  const rejects = args => assert.rejects(importRetainedGarment(env, context, args), error => error.code === 'handover_conflict');
  await rejects({...garments[0], title:'A different payload for the same receipt'});
  await rejects({...garments[0], requestId:randomUUID()});
  await rejects({...garments[0], sampleId:'product-000000000000', requestId:randomUUID()});
  const wrongPhoto = {...garments[0].photos[0], hash:garments[1].photos[0].hash};
  await rejects({...garments[0], requestId:randomUUID(), photos:[wrongPhoto]});
  await assert.rejects(importRetainedGarment(env, {...context, accountId:randomUUID()}, garments[0]), error => error.code === 'shop_not_found');
  const sourceRows = (await env.DB.prepare('SELECT external_id, metadata_json FROM v2_sources WHERE shop_id=?').bind(shopId).all()).results;
  for (const row of sourceRows) {
    const expected = garments.flatMap((g, index) => g.sources.some(s => s.shortcode === row.external_id) ? [receipts[index].productId] : []);
    assert.deepEqual(JSON.parse(row.metadata_json).productIds, expected);
  }
  const firstId = receipts[0].productId;
  const firstProduct = listed.find(p => p.id === firstId);
  assert.equal(firstProduct.measurements.notes, garments[0].measurementNotes);
  assert.equal(firstProduct.measurements.notesSource, 'inferred');
  assert.ok(Object.values(firstProduct.measurements.values).every(v => v === null));
  const correction = await seller('products/' + firstId, {method:'PATCH', data:{
    expectedVersion:firstProduct.version, title:'Seller-corrected title', status:'active',
    measurements:{...firstProduct.measurements,notes:'Seller checked the length.',notesSource:'seller',status:'confirmed',values:{skirtLength:42}}, media:[{assetId:firstProduct.coverAssetId}]
  }});
  for (const [index, garment] of garments.entries()) {
    assert.deepEqual(await importRetainedGarment(env, context, garment), {productId:receipts[index].productId, reused:true});
  }
  assert.deepEqual((await seller('products/' + firstId)).product, correction.product);
  const {storefront:preview, draftVersion} = await seller('preview');
  assert.deepEqual(preview.products.map(p => p.id), [firstId]);
  const publicRoute = 'storefront/' + identity.shop.slug;
  await request(publicRoute, {anonymous:true, status:404});
  assert.equal(await publishedEntry(env, shopId), null);
  const settings = await seller('', {method:'PATCH', data:{expectedVersion:draftVersion, whatsappNumber:'12025550123'}});
  await seller('publish', {method:'POST', data:{expectedVersion:settings.shop.draftVersion}});
  const {storefront} = await request(publicRoute, {anonymous:true});
  assert.deepEqual(storefront.products.map(p => [p.id, p.title]), [[firstId, correction.product.title]]);
  assert.equal(storefront.products[0].measurements.values.skirtLength,42);
  assert.equal(storefront.products[0].measurements.notesSource,'seller');
  assert.deepEqual(storefront.legacyProductIds, {[garments[0].sampleId]:firstId});
  const entry = await publishedEntry(env, shopId);
  assert.equal(entry.status, 302);
  assert.equal(entry.headers.get('location'), '/v2/s/' + identity.shop.slug);
  assert.equal(entry.headers.get('cache-control'), 'no-store');
  assert.equal(await publishedEntry(env, randomUUID()), null);
  console.log('Isolated handover passed: 7 distinct drafts, 5 individual covers, 2 covers for review. Replaying all 7 preserved the seller edit. Only the explicitly published product reached the customer.');
} finally {
  env.close();
  await rm(directory, {recursive:true, force:true});
}
