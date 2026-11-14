import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createTryonService, garmentPrompt, inspectImage } from '../scripts/lib/tryon.mjs';

function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([header, name, data, crc]);
}
function png(width = 20, height = 30, colour = 127) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc(height * (width * 3 + 1), colour);
  for (let row = 0; row < height; row++) rows[row * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const source = png();
const uri = (bytes = source, type = 'image/png') => `data:${type};base64,${bytes.toString('base64')}`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function fixture(t, provider, extra = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'rd-tryon-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'workspace', 'batches', 'sample', 'media');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'dress.png'), source);
  const batch = { id: 'sample', items: [{ slug: 'dress', title: 'Pink embroidered lehenga', media: [{ kind: 'source-photo', filename: 'dress.png' }], facts: { colour: { status: 'observed', value: 'Dusty pink with blue and ivory decoration.' }, work: { status: 'unknown', value: 'Unverified silk and hand embroidery must not be asserted.' }, visibleDesign: { status: 'observed', value: 'Lattice hem, pointed floral panels and two drapes.' } } }] };
  let clock = Date.now();
  const calls = [];
  const options = { root, getBatch: async () => batch, apiKey: 'not-a-real-key', now: () => clock, pollIntervalMs: 10, maxJobMs: 1000, retentionMs: 5000, fetchImpl: async (url, options) => { calls.push({ url, options }); return provider(url, options); }, ...extra };
  return { root, dir, calls, batch, options, service: createTryonService(options), advance: (ms = 20) => { clock += ms; }, body: { batchId: 'sample', itemSlug: 'dress', personImage: uri(), consent: true, requestId: randomUUID() } };
}

test('config discloses the exact paid settings without key material', async (t) => {
  const f = await fixture(t, () => { throw new Error('must not fetch'); }, { apiKey: undefined });
  assert.deepEqual(f.service.config(), { enabled: false, provider: 'fashn', model: 'tryon-max', mode: 'balanced', generationMode: 'balanced', resolution: '1k', estimatedCredits: 2, numImages: 1, maxUploadBytes: 8 * 1024 * 1024, requiresConsent: true, retentionHours: 5000 / 3_600_000 });
  await assert.rejects(f.service.create(f.body), { statusCode: 503 });
  assert.equal(f.calls.length, 0);
});

test('validates consent, upload signatures, dimensions, size and identifiers before submission', async (t) => {
  const f = await fixture(t, () => { throw new Error('must not fetch'); });
  for (const body of [
    { ...f.body, consent: false },
    { ...f.body, requestId: '../wrong' },
    { ...f.body, batchId: '../secret' },
    { ...f.body, personImage: uri(Buffer.from('this is not a photograph and not a png file')) },
    { ...f.body, personImage: uri(source, 'image/jpeg') },
    { ...f.body, personImage: uri(png(10, 10)) },
    { ...f.body, personImage: 'data:image/png;base64,' + 'A'.repeat(12 * 1024 * 1024) }
  ]) await assert.rejects(f.service.create(body));
  assert.equal(f.calls.length, 0);
  assert.equal(inspectImage(source).type, 'image/png');
});

test('rejects a garment source symlink escaping its media directory', async (t) => {
  const f = await fixture(t, () => { throw new Error('must not fetch'); });
  const outside = path.join(f.root, 'outside.png');
  await writeFile(outside, source);
  await rm(path.join(f.dir, 'dress.png'));
  await symlink(outside, path.join(f.dir, 'dress.png'));
  await assert.rejects(f.service.create(f.body), /Invalid garment image path/);
  assert.equal(f.calls.length, 0);
});

test('an analysis rejection prevents paying for a cropped or mixed-product reference', async (t) => {
  const f = await fixture(t, () => { throw new Error('must not fetch'); });
  f.batch.items[0].tryOn = { eligible: false, reason: 'Multiple outfits appear in this frame.' };
  await assert.rejects(f.service.create(f.body), /Multiple outfits/);
  assert.equal(f.calls.length, 0);
});

test('uses the analysed clean garment reference even when the display image is first', async (t) => {
  const f = await fixture(t, () => json({ id: 'prediction-selected-reference' }));
  const cleanReference = png(25, 40, 42);
  await writeFile(path.join(f.dir, 'clean-outfit.png'), cleanReference);
  f.batch.items[0].media.push({ kind: 'source-photo', filename: 'clean-outfit.png' });
  f.batch.items[0].tryOn = { eligible: true, sourceFilename: 'clean-outfit.png' };
  const job = await f.service.create({ ...f.body, sourceFilename: 'dress.png', productImage: uri(source) });
  assert.equal(job.status, 'queued');
  const sent = JSON.parse(f.calls[0].options.body);
  assert.equal(sent.inputs.product_image, uri(cleanReference));
  assert.notEqual(sent.inputs.product_image, uri(source));
  assert.deepEqual(await readFile(path.join(f.root, 'workspace', 'tryon', job.id, 'product')), cleanReference);
});

test('rejects selected references missing from allowed item image media without paying', async (t) => {
  const f = await fixture(t, () => { throw new Error('must not fetch'); });
  await writeFile(path.join(f.dir, 'unlisted.png'), png(25, 40, 42));
  for (const filename of ['unlisted.png', 'reel.mp4', '../dress.png', '', 123]) {
    f.batch.items[0].tryOn = { eligible: true, sourceFilename: filename };
    f.batch.items[0].media.push({ kind: 'instagram-reel', filename: 'reel.mp4' });
    await assert.rejects(f.service.create(f.body), /selected try-on garment reference/);
  }
  assert.equal(f.calls.length, 0);
});

test('submits one descriptive balanced 1k image and persists an idempotent request fence', async (t) => {
  const f = await fixture(t, () => json({ id: 'prediction-1', error: null }));
  const [job, duplicate] = await Promise.all([f.service.create(f.body), f.service.create(f.body)]);
  assert.equal(job.id, duplicate.id);
  assert.equal(job.status, 'queued');
  assert.equal(f.calls.length, 1);
  const sent = JSON.parse(f.calls[0].options.body);
  assert.equal(f.calls[0].url, 'https://api.fashn.ai/v1/run');
  assert.equal(f.calls[0].options.redirect, 'error');
  assert.equal(sent.model_name, 'tryon-max');
  assert.equal(sent.inputs.generation_mode, 'balanced');
  assert.equal(sent.inputs.resolution, '1k');
  assert.equal(sent.inputs.num_images, 1);
  assert.equal(sent.inputs.return_base64, true);
  assert.match(sent.inputs.prompt, /neckline depth and shape/);
  assert.match(sent.inputs.prompt, /Lattice hem/);
  assert.doesNotMatch(sent.inputs.prompt, /Unverified silk/);
  assert.doesNotMatch(JSON.stringify(job), /not-a-real-key|base64|prediction-1/);
  const dir = path.join(f.root, 'workspace', 'tryon', job.id);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  for (const filename of await readdir(dir)) assert.equal((await stat(path.join(dir, filename))).mode & 0o777, 0o600);
  await assert.rejects(f.service.create({ ...f.body, personImage: uri(png(20, 30, 80)) }), { statusCode: 409 });
  assert.equal(f.calls.length, 1);
});

test('polling survives a service restart, saves the result and removes source uploads', async (t) => {
  let polls = 0;
  const f = await fixture(t, (url) => url.endsWith('/run') ? json({ id: 'prediction-2' }) : json(++polls === 1 ? { status: 'processing' } : { status: 'completed', output: [uri()] }));
  const job = await f.service.create(f.body);
  assert.equal((await f.service.get(job.id)).status, 'queued');
  assert.equal(f.calls.length, 1);
  f.advance();
  const restarted = createTryonService(f.options);
  assert.equal((await restarted.get(job.id)).status, 'processing');
  f.advance();
  const complete = await restarted.get(job.id);
  assert.equal(complete.status, 'completed');
  assert.equal(complete.outputUrl, `/tryon-media/${job.id}/result.png`);
  assert.deepEqual((await restarted.media(job.id)).data, source);
  assert.equal(f.calls.filter((call) => call.url.endsWith('/run')).length, 1);
  assert.deepEqual((await readdir(path.join(f.root, 'workspace', 'tryon', job.id))).sort(), ['job.json', 'result']);
});

test('provider failure details are never reflected back to the shopper', async (t) => {
  const f = await fixture(t, (url) => json(url.endsWith('/run') ? { id: 'prediction-3' } : { status: 'failed', error: { message: 'not-a-real-key data:image/png;base64,private-photo' } }));
  const job = await f.service.create(f.body);
  f.advance();
  const failed = await f.service.get(job.id);
  assert.equal(failed.status, 'failed');
  assert.doesNotMatch(JSON.stringify(failed), /not-a-real-key|base64|private-photo/);
});

test('an ambiguous submission never resubmits, including after restart', async (t) => {
  const f = await fixture(t, () => { throw new Error('network error not-a-real-key private-photo'); });
  const job = await f.service.create(f.body);
  assert.equal(job.status, 'submission-unknown');
  assert.doesNotMatch(job.error, /not-a-real-key|private-photo/);
  const restarted = createTryonService(f.options);
  assert.equal((await restarted.create(f.body)).status, 'submission-unknown');
  assert.equal((await restarted.get(job.id)).status, 'submission-unknown');
  assert.equal(f.calls.length, 1);
});

test('an explicit provider rejection gives an actionable error without copying response content', async (t) => {
  const f = await fixture(t, () => json({ error: 'secret not-a-real-key private-photo' }, 401));
  const job = await f.service.create(f.body);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /HTTP 401/);
  assert.doesNotMatch(job.error, /not-a-real-key|private-photo/);
  await f.service.create(f.body);
  assert.equal(f.calls.length, 1);
});

test('a crash during submission becomes uncertain and cannot cause a second paid call', async (t) => {
  const f = await fixture(t, () => json({ id: 'prediction-crash' }));
  const job = await f.service.create(f.body);
  const file = path.join(f.root, 'workspace', 'tryon', job.id, 'job.json');
  const record = JSON.parse(await readFile(file, 'utf8'));
  record.status = 'submitting';
  delete record.providerId;
  await writeFile(file, JSON.stringify(record));
  const restarted = createTryonService(f.options);
  assert.equal((await restarted.get(job.id)).status, 'submission-unknown');
  await restarted.create(f.body);
  assert.equal(f.calls.length, 1);
});

test('transient status errors recover without another paid submission', async (t) => {
  let fail = true;
  const f = await fixture(t, (url) => {
    if (url.endsWith('/run')) return json({ id: 'prediction-recover' });
    if (fail) { fail = false; throw new Error('provider unavailable'); }
    return json({ status: 'completed', output: [uri()] });
  });
  const job = await f.service.create(f.body);
  f.advance();
  assert.equal((await f.service.get(job.id)).status, 'queued');
  f.advance();
  assert.equal((await f.service.get(job.id)).status, 'completed');
  assert.equal(f.calls.filter((call) => call.url.endsWith('/run')).length, 1);
});

test('CDN redirects are validated before each download, without forwarding credentials', async (t) => {
  const f = await fixture(t, (url, options) => {
    if (url.endsWith('/run')) return json({ id: 'prediction-download' });
    if (url.includes('/status/')) return json({ status: 'completed', output: ['https://cdn.fashn.ai/prediction/output.png'] });
    assert.equal(url, 'https://cdn.fashn.ai/prediction/output.png');
    assert.equal(options.headers, undefined);
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } });
  });
  const job = await f.service.create(f.body);
  f.advance();
  assert.equal((await f.service.get(job.id)).status, 'processing');
  assert.ok(f.calls.every((call) => !call.url.startsWith('http:')));
  f.advance(2000);
  assert.equal((await f.service.get(job.id)).status, 'timed-out');
  assert.equal(f.calls.filter((call) => call.url.endsWith('/run')).length, 1);
});

test('both documented delivery domains work and permitted redirects never forward the key', async (t) => {
  const f = await fixture(t, (url, options) => {
    if (url.endsWith('/run')) return json({ id: 'prediction-media' });
    if (url.includes('/status/')) return json({ status: 'completed', output: ['https://cdn.fashn.ai/prediction/output.png'] });
    assert.equal(options.headers, undefined);
    return url.startsWith('https://cdn.fashn.ai/')
      ? new Response(null, { status: 302, headers: { location: 'https://media.fashn.ai/prediction/output.png' } })
      : new Response(source, { headers: { 'content-type': 'image/png' } });
  });
  const job = await f.service.create(f.body);
  f.advance();
  assert.equal((await f.service.get(job.id)).status, 'completed');
});

test('deletion removes all photos and prevents replay of the same paid request', async (t) => {
  const f = await fixture(t, () => json({ id: 'prediction-delete' }));
  const job = await f.service.create(f.body);
  const removed = await f.service.remove(job.id);
  assert.equal(removed.status, 'deleted');
  await assert.rejects(stat(path.join(f.root, 'workspace', 'tryon', job.id)), { code: 'ENOENT' });
  await assert.rejects(f.service.media(job.id), { statusCode: 404 });
  assert.equal((await f.service.create(f.body)).status, 'deleted');
  assert.equal(f.calls.length, 1);
  const receipt = await readFile(path.join(f.root, 'workspace', 'tryon', '.receipts', `${job.id}.json`), 'utf8');
  assert.doesNotMatch(receipt, /base64|prediction-delete|sample|dress|not-a-real-key/);
});

test('expired jobs remove private images and cannot accidentally trigger a new charge', async (t) => {
  const f = await fixture(t, () => json({ id: 'prediction-expired' }));
  const job = await f.service.create(f.body);
  f.advance(60_001);
  assert.equal((await f.service.get(job.id)).status, 'expired');
  await assert.rejects(stat(path.join(f.root, 'workspace', 'tryon', job.id)), { code: 'ENOENT' });
  assert.equal((await f.service.create(f.body)).status, 'expired');
  assert.equal(f.calls.length, 1);
});

test('the server cleanup hook deletes expired photos without a shopper request', async (t) => {
  const f = await fixture(t, () => json({ id: 'prediction-cleanup' }));
  const job = await f.service.create(f.body);
  f.advance(5001);
  await f.service.cleanup();
  await assert.rejects(stat(path.join(f.root, 'workspace', 'tryon', job.id)), { code: 'ENOENT' });
  assert.equal(f.calls.length, 1);
});

test('prompt preserves actual garment detail without asserting unknown commercial facts', () => {
  const prompt = garmentPrompt({ title: 'Pastel lehenga', facts: { visibleDesign: { value: 'Framed blue floral medallions and a lattice border.', status: 'observed' }, fabric: { value: 'Unknown luxury fabric', status: 'unknown' } }, design: { neckline: 'Wide sweetheart front with scalloped edge', sleeves: 'Short sheer sleeves', embroidery: ['Raised silver thread', 'Blue floral centres'], motifPlacement: 'Vertical pointed panels', hem: 'Diamond lattice above floral band', dupattas: ['Blue drape on right', 'Pink drape on left'], uncertainties: ['Back closure is not visible'] } });
  assert.match(prompt, /preserve that person's face/);
  assert.match(prompt, /Framed blue floral medallions/);
  assert.match(prompt, /neckline: Wide sweetheart/);
  assert.match(prompt, /Raised silver thread; Blue floral centres/);
  assert.match(prompt, /Diamond lattice above floral band/);
  assert.match(prompt, /Blue drape on right; Pink drape on left/);
  assert.match(prompt, /Uncertain or obscured details.*Back closure is not visible/);
  assert.doesNotMatch(prompt, /Unknown luxury fabric/);
});
