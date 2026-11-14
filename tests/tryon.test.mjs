import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createTryonService, garmentPrompt, inspectImage, nativeImageProof } from '../scripts/lib/tryon.mjs';

function crc32(bytes) { let crc = 0xFFFFFFFF; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1)); } return (crc ^ 0xFFFFFFFF) >>> 0; }
function chunk(type, data) { const name = Buffer.from(type), header = Buffer.alloc(4), crc = Buffer.alloc(4); header.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([name, data]))); return Buffer.concat([header, name, data, crc]); }
function png(width = 20, height = 30, colour = 127) { const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2; const rows = Buffer.alloc(height * (width * 3 + 1), colour); for (let row = 0; row < height; row++) rows[row * (width * 3 + 1)] = 0; return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]); }
const source = png(), generated = png(30, 45, 90);
const uri = (bytes = source, type = 'image/png') => `data:${type};base64,${bytes.toString('base64')}`;

async function fixture(t, { execute, authenticated = true, feature = true, extra = {} } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'rd-chatgpt-tryon-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'workspace', 'batches', 'sample', 'media'); await mkdir(dir, { recursive: true }); await writeFile(path.join(dir, 'dress.png'), source);
  const batch = { id: 'sample', items: [{ slug: 'dress', title: 'Pink embroidered lehenga', media: [{ kind: 'source-photo', filename: 'dress.png' }], facts: { colour: { status: 'observed', value: 'Dusty pink with blue and ivory decoration.' }, work: { status: 'unknown', value: 'Unverified silk must not be asserted.' } }, design: { neckline: 'Sweetheart with scalloped edge', sleeves: 'Short sheer sleeves', motifPlacement: 'A middle horizontal row of framed blue floral medallions', hem: 'Diamond lattice above a floral border', embroidery: ['Raised ivory threads', 'Blue stone centres'], dupattas: ['Blue drape on right', 'Pink drape on left'], uncertainties: ['Back closure is obscured'] } }] };
  let clock = Date.now(), workerStarted; const calls = [], workers = [];
  const started = new Promise((resolve) => { workerStarted = resolve; });
  const codexHome = path.join(root, 'codex-home'); await mkdir(path.join(codexHome, 'generated_images'), { recursive: true });
  const defaultExecute = async (command, args, options) => {
    const imagePath = path.join(options.cwd, 'output', 'native-preview.png'); await writeFile(imagePath, generated);
    await writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify({ status: 'completed', imagePath, tool: 'image_generation' }));
    return { code: 0, stdout: JSON.stringify({ type: 'item.completed', item: { id: 'native-tool-1', type: 'image_generation', result: imagePath, saved_path: imagePath } }) + '\n', stderr: '' };
  };
  const runner = async (command, args, options) => {
    calls.push({ command, args, options });
    if (args[0] === 'login') return { code: authenticated ? 0 : 1, stdout: '', stderr: authenticated ? 'Logged in using ChatGPT' : 'Not logged in' };
    if (args[0] === 'features') return { code: 0, stdout: `image_generation stable ${feature}\n`, stderr: '' };
    workers.push({ command, args, options }); workerStarted(); return (execute || defaultExecute)(command, args, options, { defaultExecute, codexHome });
  };
  const options = { root, getBatch: async () => batch, runner, codexHome, now: () => clock, maxJobMs: 1000, retentionMs: 5000, ...extra };
  return { root, dir, batch, calls, workers, started, options, service: createTryonService(options), advance: (ms) => { clock += ms; }, body: { batchId: 'sample', itemSlug: 'dress', personImage: uri(), consent: true, requestId: randomUUID() } };
}

test('config requires the ChatGPT login and native feature, never an API key', async (t) => {
  const f = await fixture(t);
  const config = await f.service.config();
  assert.equal(config.provider, 'chatgpt'); assert.equal(config.execution, 'codex-built-in-image-generation'); assert.equal(config.requiresApiKey, false); assert.equal(config.billing, 'included-codex-usage'); assert.equal(config.enabled, true); assert.equal(config.estimatedCredits, undefined); assert.equal(f.workers.length, 0);
  for (const options of [{ authenticated: false }, { feature: false }]) { const other = await fixture(t, options); assert.equal((await other.service.config()).enabled, false); await assert.rejects(other.service.create(other.body), { statusCode: 503 }); assert.equal(other.workers.length, 0); }
});

test('validates consent, signature, dimensions, size and request identifiers before starting a worker', async (t) => {
  const f = await fixture(t);
  for (const body of [{ ...f.body, consent: false }, { ...f.body, requestId: '../wrong' }, { ...f.body, batchId: '../secret' }, { ...f.body, personImage: uri(Buffer.from('this is not a photograph and not a png file')) }, { ...f.body, personImage: uri(source, 'image/jpeg') }, { ...f.body, personImage: uri(png(10, 10)) }, { ...f.body, personImage: 'data:image/png;base64,' + 'A'.repeat(12 * 1024 * 1024) }]) await assert.rejects(f.service.create(body));
  assert.equal(f.workers.length, 0); assert.equal(inspectImage(source).type, 'image/png');
});

test('analysis eligibility and selected source validation block unsuitable or injected references', async (t) => {
  const f = await fixture(t);
  f.batch.items[0].tryOn = { eligible: false, reason: 'Multiple outfits appear in this frame.' }; await assert.rejects(f.service.create(f.body), /Multiple outfits/);
  for (const filename of ['unlisted.png', '../dress.png', '', 123]) { f.batch.items[0].tryOn = { eligible: true, sourceFilename: filename }; await assert.rejects(f.service.create(f.body), /selected try-on garment reference/); }
  const outside = path.join(f.root, 'outside.png'); await writeFile(outside, source); await rm(path.join(f.dir, 'dress.png')); await symlink(outside, path.join(f.dir, 'dress.png')); f.batch.items[0].tryOn = { eligible: true }; await assert.rejects(f.service.create(f.body), /Invalid garment image path/);
  assert.equal(f.workers.length, 0);
});

test('returns immediately, attaches the exact selected garment and detailed identity prompt, and deduplicates', async (t) => {
  let release; const gate = new Promise((resolve) => { release = resolve; });
  const f = await fixture(t, { execute: async (command, args, options, helpers) => { await gate; return helpers.defaultExecute(command, args, options); } });
  const selected = png(25, 40, 42); await writeFile(path.join(f.dir, 'clean.png'), selected); f.batch.items[0].media.push({ kind: 'source-photo', filename: 'clean.png' }); f.batch.items[0].tryOn = { eligible: true, sourceFilename: 'clean.png' };
  const [job, duplicate] = await Promise.all([f.service.create({ ...f.body, sourceFilename: 'dress.png' }), f.service.create(f.body)]);
  assert.equal(job.id, duplicate.id); assert.ok(['queued', 'processing'].includes(job.status));
  // Allow the background worker to start without completing it.
  await f.started;
  assert.equal(f.workers.length, 1);
  const call = f.workers[0]; const indexes = call.args.flatMap((arg, index) => arg === '--image' ? [index] : []);
  assert.equal(indexes.length, 2); assert.match(call.args[indexes[0] + 1], /person\.png$/); assert.match(call.args[indexes[1] + 1], /garment\.png$/);
  assert.deepEqual(await readFile(call.args[indexes[1] + 1]), selected);
  assert.ok(call.args.includes('--json')); assert.ok(call.args.includes('--ephemeral')); assert.ok(call.args.includes('--ignore-user-config')); assert.ok(call.args.includes('features.shell_tool=false')); assert.ok(call.args.includes('workspace-write')); assert.deepEqual(call.args.slice(-2), ['--', '-']);
  assert.match(call.options.input, /\$imagegen/); assert.match(call.options.input, /Input image 1: the shopper/); assert.match(call.options.input, /Sweetheart with scalloped edge/); assert.match(call.options.input, /middle horizontal row/); assert.doesNotMatch(call.options.input, /Unverified silk/);
  assert.equal(call.options.env.OPENAI_API_KEY, undefined); assert.equal(call.options.env.FASHN_API_KEY, undefined);
  assert.equal((await stat(path.join(f.root, 'workspace', 'tryon', job.id))).mode & 0o777, 0o700);
  await assert.rejects(f.service.create({ ...f.body, personImage: uri(png(20, 30, 70)) }), { statusCode: 409 });
  release(); const completed = await f.service.waitForJob(job.id);
  assert.equal(completed.status, 'completed'); assert.equal(completed.provider, 'chatgpt'); assert.deepEqual((await f.service.media(job.id)).data, generated);
  assert.equal(completed.outputUrl, `/tryon-media/${job.id}/result.png`); assert.equal(f.workers.length, 1);
  assert.deepEqual((await readdir(path.join(f.root, 'workspace', 'tryon', job.id))).sort(), ['job.json', 'result']);
});

test('copies a proven native artifact from CODEX_HOME and removes its redundant native file', async (t) => {
  let output;
  const f = await fixture(t, { execute: async (command, args, options, { codexHome }) => {
    output = path.join(codexHome, 'generated_images', 'from-native.png'); await writeFile(output, generated);
    await writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify({ status: 'completed', imagePath: output, tool: 'image_generation' }));
    return { code: 0, events: [{ type: 'item.completed', item: { type: 'imageGeneration', id: 'native2', status: 'completed', savedPath: output, result: 'image' } }] };
  } });
  const job = await f.service.create(f.body); assert.equal((await f.service.waitForJob(job.id)).status, 'completed'); await assert.rejects(stat(output), { code: 'ENOENT' });
});

test('a result-only native event cannot claim or delete another fresh shopper image', async (t) => {
  let unrelated;
  const f = await fixture(t, { execute: async (command, args, options, { codexHome }) => {
    unrelated = path.join(codexHome, 'generated_images', 'another-shopper.png');
    await writeFile(unrelated, generated);
    await writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify({ status: 'completed', imagePath: unrelated, tool: 'image_generation' }));
    return { code: 0, events: [{ type: 'item.completed', item: { type: 'image_generation', status: 'completed', result: 'native generation finished, but no artifact path was supplied' } }] };
  } });
  const job = await f.service.create(f.body);
  const failed = await f.service.waitForJob(job.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /did not match the native tool artifact/);
  assert.deepEqual(await readFile(unrelated), generated, 'an unrelated shopper artifact must remain intact');
  await assert.rejects(f.service.media(job.id), { statusCode: 404 });
  assert.equal(f.workers.length, 1);
});

test('a final message claiming generation is insufficient without a native tool event', async (t) => {
  const f = await fixture(t, { execute: async (command, args, options, { defaultExecute }) => { const result = await defaultExecute(command, args, options); return { ...result, stdout: JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'I generated the image with image_generation.' } }) }; } });
  const job = await f.service.create(f.body); const failed = await f.service.waitForJob(job.id); assert.equal(failed.status, 'failed'); assert.match(failed.error, /No verified native/); await f.service.create(f.body); assert.equal(f.workers.length, 1);
});

test('rejects manifests outside allowed folders and native event/path mismatches', async (t) => {
  for (const mismatch of [false, true]) {
    const f = await fixture(t, { execute: async (command, args, options) => {
      const imagePath = path.join(options.cwd, mismatch ? 'output/manifest.png' : 'outside-output.png'); await writeFile(imagePath, generated);
      const savedPath = mismatch ? path.join(options.cwd, 'output/actual-native.png') : imagePath; if (mismatch) await writeFile(savedPath, generated);
      await writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify({ status: 'completed', imagePath, tool: 'image_generation' }));
      return { code: 0, events: [{ type: 'item.completed', item: { type: 'image_generation', status: 'completed', saved_path: savedPath, result: 'image' } }] };
    } });
    const job = await f.service.create(f.body); assert.equal((await f.service.waitForJob(job.id)).status, 'failed');
  }
});

test('an unchanged input copy cannot masquerade as generated output', async (t) => {
  const f = await fixture(t, { execute: async (command, args, options) => { const imagePath = path.join(options.cwd, 'output', 'copy.png'); await writeFile(imagePath, source); await writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify({ status: 'completed', imagePath, tool: 'image_generation' })); return { code: 0, events: [{ type: 'item.completed', item: { type: 'image_generation', status: 'completed', saved_path: imagePath, result: 'image' } }] }; } });
  const job = await f.service.create(f.body); assert.match((await f.service.waitForJob(job.id)).error, /unchanged input/);
});

test('a persisted in-flight job becomes interrupted after restart without regenerating', async (t) => {
  const f = await fixture(t); const job = await f.service.create(f.body); await f.service.waitForJob(job.id);
  const file = path.join(f.root, 'workspace', 'tryon', job.id, 'job.json'), record = JSON.parse(await readFile(file, 'utf8')); record.status = 'processing'; await writeFile(file, JSON.stringify(record));
  const restarted = createTryonService(f.options); assert.equal((await restarted.get(job.id)).status, 'submission-unknown'); assert.equal((await restarted.create(f.body)).status, 'submission-unknown'); assert.equal(f.workers.length, 1);
});

test('deletion cancels a local worker, removes photos and prevents duplicate account usage', async (t) => {
  const f = await fixture(t, { execute: async (command, args, options) => new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })) });
  const job = await f.service.create(f.body); await f.started; const removed = await f.service.remove(job.id); assert.equal(removed.status, 'deleted');
  await assert.rejects(stat(path.join(f.root, 'workspace', 'tryon', job.id)), { code: 'ENOENT' }); assert.equal((await f.service.create(f.body)).status, 'deleted'); assert.equal(f.workers.length, 1);
});

test('expiry removes private photos without another generation', async (t) => {
  const f = await fixture(t); const job = await f.service.create(f.body); await f.service.waitForJob(job.id); f.advance(5001); await f.service.cleanup(); assert.equal((await f.service.get(job.id)).status, 'expired'); await assert.rejects(f.service.media(job.id), { statusCode: 404 }); assert.equal((await f.service.create(f.body)).status, 'expired'); assert.equal(f.workers.length, 1);
});

test('legacy provider jobs are never polled or served as ChatGPT results', async (t) => {
  const f = await fixture(t); const id = createHash('sha256').update(f.body.requestId).digest('hex').slice(0, 32), directory = path.join(f.root, 'workspace', 'tryon', id); await mkdir(directory, { recursive: true }); await writeFile(path.join(directory, 'job.json'), JSON.stringify({ id, status: 'completed', expiresAt: new Date(Date.now() + 5000).toISOString() }));
  await assert.rejects(f.service.get(id), { statusCode: 410 }); await assert.rejects(f.service.create(f.body), { statusCode: 409 }); await assert.rejects(f.service.media(id), { statusCode: 404 }); assert.equal(f.workers.length, 0);
});

test('recognises native JSONL protocol variants but not model assertions or failures', () => {
  for (const event of [{ type: 'item.completed', item: { type: 'image_generation', saved_path: '/image.png', result: 'image' } }, { type: 'item.completed', item: { type: 'imageGeneration', status: 'completed', savedPath: '/image.png' } }, { type: 'image_generation_end', saved_path: '/image.png', call_id: '1' }, { type: 'event_msg', payload: { type: 'image_generation_end', saved_path: '/image.png' } }]) assert.equal(nativeImageProof({ stdout: JSON.stringify(event) }).length, 1);
  for (const event of [{ type: 'item.completed', item: { type: 'agent_message', text: 'image_generation completed' } }, { type: 'item.started', item: { type: 'image_generation', saved_path: '/image.png' } }, { type: 'image_generation_end', saved_path: '/image.png', error: 'failed' }]) assert.equal(nativeImageProof({ stdout: JSON.stringify(event) }).length, 0);
});

test('detailed prompt preserves construction, embroidery and the shopper identity', () => { const prompt = garmentPrompt({ title: 'Pastel lehenga', design: { neckline: 'Sweetheart front', embroidery: ['Raised silver thread', 'Blue floral centres'], hem: 'Diamond lattice above floral band', dupattas: ['Blue drape on right', 'Pink drape on left'], uncertainties: ['Back closure is not visible'] } }); assert.match(prompt, /preserve that person's face/i); assert.match(prompt, /Sweetheart front/); assert.match(prompt, /Raised silver thread; Blue floral centres/); assert.match(prompt, /Diamond lattice above floral band/); assert.match(prompt, /Blue drape on right; Pink drape on left/); });
