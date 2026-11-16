import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, rm, symlink, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { exportShopperPreview } from '../scripts/export-shopper-preview.mjs';

const videoBytes = Buffer.from('fixture-only: never passed to an actual video decoder');
const verified = { verified: true, verification: 'ffprobe-frames-v1', frameCount: 10, durationSeconds: 1 };
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const png = Buffer.alloc(45);
Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
png.writeUInt32BE(13, 8); png.write('IHDR', 12); png.writeUInt32BE(20, 16); png.writeUInt32BE(30, 20); png.write('IEND', 37);
const designKeys = ['category', 'colour', 'silhouette', 'neckline', 'sleeves', 'embroidery', 'motifPlacement', 'hem', 'dupattas', 'uncertainties'];
const keys = (value, expected) => assert.deepEqual(Object.keys(value).sort(), [...expected].sort());

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'rd-public-preview-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const batchId = 'sample';
  const batchDirectory = path.join(root, 'workspace', 'batches', batchId);
  const mediaDirectory = path.join(batchDirectory, 'media');
  const outDir = path.join(root, 'workspace', 'sites', 'phone-preview', 'dist');
  await mkdir(mediaDirectory, { recursive: true });
  await mkdir(path.join(root, 'preview'));
  for (const [filename, content] of Object.entries({ 'index.html': '<h1>Public preview</h1>', 'app.js': 'fetch("./catalogue.json");', 'styles.css': 'body{margin:0}', 'contract.js':'/* fixed contract */', 'metrics.js':'/* fixed metrics */' })) await writeFile(path.join(root, 'preview', filename), content);
  await writeFile(path.join(mediaDirectory, 'dress.png'), png);
  await writeFile(path.join(mediaDirectory, 'source.mp4'), videoBytes);
  await writeFile(path.join(mediaDirectory, 'excluded.png'), png);
  await writeFile(path.join(mediaDirectory, 'excluded.mp4'), videoBytes);
  const batch = {
    id: batchId, status: 'private-draft', createdAt: 'private-timestamp',
    seller: { name: 'Seller', handle: 'seller', whatsappNumber: 'PRIVATE-CONTACT', secret: 'PRIVATE-SELLER' },
    collection: { name: 'PRIVATE-COLLECTION', description: 'PRIVATE-DESCRIPTION' },
    analysis: { status: 'complete', privatePrompt: 'PRIVATE-ANALYSIS' },
    sourcePosts: [{ id: 'ig-source', url: 'https://www.instagram.com/reel/source/', caption: 'PRIVATE-CAPTION', video: { ...verified, filename: 'source.mp4', sha256: digest(videoBytes) } }],
    excludedPosts: [{ sourcePostId: 'ig-excluded', reason: 'PRIVATE-EXCLUSION' }],
    items: [{
      id: 'dress', slug: 'dress', title: 'Red <script>garment</script>', state: 'needs-seller-review',
      source: { filename: 'dress.png', sourcePostIds: ['ig-source'], sourceUnitIds: ['PRIVATE-UNIT'], importedAt: 'PRIVATE-TIME' },
      design: { ...Object.fromEntries(designKeys.filter((key) => key !== 'uncertainties').map((key) => [key, `Observed ${key}`])), uncertainties: ['Back is obscured'], unitId: 'PRIVATE-UNIT', representativeImageIndex: 0, tryOnSuitability: 'suitable', tryOnReason: 'PRIVATE-REASON', extra: 'PRIVATE-DESIGN' },
      media: [
        { kind: 'source-photo', filename: 'dress.png', approval: 'pending', sourcePostId: 'ig-source', secret: 'PRIVATE-MEDIA' },
        { kind: 'instagram-reel', filename: 'source.mp4', url: 'https://instagram.com/reel/source/?utm_source=private', sourcePostId: 'ig-source', mixedProducts: true, approval: 'pending', playback: 'local-video', secret: 'PRIVATE-MEDIA' },
      ],
      facts: { price: { value: 'PRIVATE-PRICE', status: 'observed', evidence: 'PRIVATE-EVIDENCE' }, fabric: { value: 'PRIVATE-FABRIC', status: 'seller-confirmed' }, availability: { value: 'PRIVATE-AVAILABILITY', status: 'seller-confirmed' } },
      grouping: { evidence: 'PRIVATE-GROUPING' }, tryOn: { eligible: true, sourceFilename: 'dress.png' }, notes: ['PRIVATE-NOTES'], audit: [{ actor: 'PRIVATE-ACTOR' }], extra: 'PRIVATE-ITEM',
    }],
  };
  const save = () => writeFile(path.join(batchDirectory, 'batch.json'), JSON.stringify(batch));
  const calls = [];
  const exportPreview = async (overrides = {}) => {
    await save();
    return exportShopperPreview({ root, batchId, outDir, videoValidator: async (file) => { calls.push(file); return { ...verified }; }, ...overrides });
  };
  return { root, batchId, batchDirectory, mediaDirectory, outDir, batch, save, exportPreview, calls };
}

test('public export uses a strict field allowlist and copies only referenced original media', async (t) => {
  const f = await fixture(t);
  const result = await f.exportPreview();
  assert.equal(result.products, 1); assert.equal(result.reelReferences, 1);
  assert.equal(result.photoAssets, 1); assert.equal(result.videoAssets, 1);
  assert.equal(result.assetBytes, png.length + videoBytes.length);
  const raw = await readFile(path.join(f.outDir, 'catalogue.json'), 'utf8');
  const data = JSON.parse(raw);
  keys(data, ['seller', 'notice', 'products']); keys(data.seller, ['name', 'handle']);
  assert.match(data.notice, /read-only/); assert.match(data.notice, /not seller-confirmed/);
  const product = data.products[0];
  keys(product, ['id', 'slug', 'title', 'design', 'price', 'photos', 'reels']);
  keys(product.design, designKeys); keys(product.photos[0], ['filename']); keys(product.reels[0], ['url', 'mixedProducts', 'filename']);
  assert.equal(product.title, 'Red <script>garment</script>');
  assert.equal(product.price, null); assert.equal(product.reels[0].mixedProducts, true);
  assert.equal(product.reels[0].url, 'https://www.instagram.com/reel/source/');
  assert.doesNotMatch(raw, /PRIVATE-|<script>|utm_source|sourcePostId|tryOn|audit/);
  assert.deepEqual((await readdir(path.join(f.outDir, 'media'))).sort(), ['dress.png', 'source.mp4']);
  assert.deepEqual((await readdir(f.outDir)).sort(), ['.preview-build.json', 'app.js', 'catalogue.json', 'contract.js', 'index.html', 'media', 'metrics.js', 'styles.css']);
  assert.deepEqual(await readFile(path.join(f.outDir, 'media', 'dress.png')), png);
  assert.deepEqual(await readFile(path.join(f.outDir, 'media', 'source.mp4')), videoBytes);
  assert.equal(f.calls.length, 1);
});

test('a price is public only after seller confirmation', async (t) => {
  for (const status of ['unknown', 'observed', 'pending', 'seller-confirmed']) {
    await t.test(status, async (t) => {
      const f = await fixture(t); f.batch.items[0].facts.price = { value: '₹42,000', status, evidence: 'PRIVATE-PRICE-EVIDENCE' };
      await f.exportPreview();
      const data = JSON.parse(await readFile(path.join(f.outDir, 'catalogue.json'), 'utf8'));
      assert.equal(data.products[0].price, status === 'seller-confirmed' ? '₹42,000' : null);
    });
  }
});

test('a local video must match its verified source id, URL, filename and hash', async (t) => {
  const mutations = {
    'wrong source id': (f) => { f.batch.items[0].media[1].sourcePostId = 'ig-other'; },
    'wrong original URL': (f) => { f.batch.items[0].media[1].url = 'https://www.instagram.com/reel/other/'; },
    'unsafe original URL': (f) => { f.batch.items[0].media[1].url = 'https://www.instagram.com.evil.test/reel/source/'; },
    'wrong filename': (f) => { f.batch.items[0].media[1].filename = 'excluded.mp4'; },
    'unverified source': (f) => { f.batch.sourcePosts[0].video.verified = false; },
    'wrong verification version': (f) => { f.batch.sourcePosts[0].video.verification = 'old-version'; },
    'changed source bytes': (f) => { f.batch.sourcePosts[0].video.sha256 = '0'.repeat(64); },
  };
  for (const [name, mutate] of Object.entries(mutations)) await t.test(name, async (t) => {
    const f = await fixture(t); mutate(f); await assert.rejects(f.exportPreview(), /source|Instagram URL|video/i);
  });
  await t.test('validator rejects decoding failure', async (t) => {
    const f = await fixture(t);
    await assert.rejects(f.exportPreview({ videoValidator: async () => ({ ...verified, verified: false }) }), /verified playable video/);
  });
});

test('every deduplicated video reference must still satisfy its expected source hash', async (t) => {
  const f = await fixture(t);
  f.batch.sourcePosts.push({ id: 'ig-other', url: 'https://www.instagram.com/reel/other/', video: { ...verified, filename: 'source.mp4', sha256: '0'.repeat(64) } });
  f.batch.items[0].media.push({ kind: 'instagram-reel', filename: 'source.mp4', url: 'https://www.instagram.com/reel/other/', sourcePostId: 'ig-other' });
  await assert.rejects(f.exportPreview(), /source|hash|match/i);
});

test('source filenames reject traversal and symlink escapes', async (t) => {
  for (const filename of ['../outside.png', '/outside.png', 'sub/dress.png', 'sub\\dress.png']) await t.test(filename, async (t) => {
    const f = await fixture(t); f.batch.items[0].media[0].filename = filename;
    await assert.rejects(f.exportPreview(), /asset filename/);
  });
  await t.test('individual file symlink escape', async (t) => {
    const f = await fixture(t); const outside = path.join(f.root, 'outside.png');
    await writeFile(outside, png); await rm(path.join(f.mediaDirectory, 'dress.png'));
    await symlink(outside, path.join(f.mediaDirectory, 'dress.png'));
    await assert.rejects(f.exportPreview(), /selected collection|symlink/i);
  });
  await t.test('media directory symlink escape', async (t) => {
    const f = await fixture(t); const outside = path.join(f.root, 'outside-media');
    await rename(f.mediaDirectory, outside); await symlink(outside, f.mediaDirectory);
    await assert.rejects(f.exportPreview(), /selected collection|symlink/i);
  });
});

test('raw, pending and empty collections cannot be exported', async (t) => {
  for (const status of [undefined, 'pending', 'running', 'failed']) await t.test(String(status), async (t) => {
    const f = await fixture(t); f.batch.analysis = { status };
    await assert.rejects(f.exportPreview(), /analyzed collection/);
  });
  await t.test('empty analyzed collection', async (t) => {
    const f = await fixture(t); f.batch.items = [];
    await assert.rejects(f.exportPreview(), /empty collection/);
  });
});

test('export refuses unrelated output directories and unknown existing files', async (t) => {
  await t.test('outside dedicated sites dist', async (t) => {
    const f = await fixture(t);
    await assert.rejects(f.exportPreview({ outDir: path.join(f.root, 'dist') }), /dedicated/);
  });
  await t.test('unmarked output', async (t) => {
    const f = await fixture(t); await mkdir(f.outDir, { recursive: true });
    const file = path.join(f.outDir, 'index.html'); await writeFile(file, 'UNRELATED');
    await assert.rejects(f.exportPreview(), /unrelated preview/); assert.equal(await readFile(file, 'utf8'), 'UNRELATED');
  });
  await t.test('unknown files in marked output', async (t) => {
    const f = await fixture(t); await f.exportPreview(); const unknown = path.join(f.outDir, 'unrelated.txt');
    await writeFile(unknown, 'UNRELATED'); await assert.rejects(f.exportPreview(), /Unexpected files/);
    assert.equal(await readFile(unknown, 'utf8'), 'UNRELATED');
  });
  await t.test('stale or unrelated media in marked output', async (t) => {
    const f = await fixture(t); await f.exportPreview(); const unknown = path.join(f.outDir, 'media', 'unrelated.png');
    await writeFile(unknown, png); await assert.rejects(f.exportPreview(), /media not referenced/);
    assert.deepEqual(await readFile(unknown), png);
  });
});

test('rebuild cannot follow output file symlinks outside its dist directory', async (t) => {
  for (const relative of ['index.html', 'app.js', 'styles.css', 'contract.js', 'metrics.js', 'catalogue.json', '.preview-build.json', 'media/dress.png', 'media/source.mp4']) await t.test(relative, async (t) => {
    const f = await fixture(t); await f.exportPreview();
    const target = path.join(f.outDir, relative), outside = path.join(f.root, 'outside-target');
    // Use original content so a symlinked build marker remains syntactically valid.
    const before = await readFile(target); await writeFile(outside, before); await rm(target); await symlink(outside, target);
    await assert.rejects(f.exportPreview(), /symlink|output|regular file/i);
    assert.deepEqual(await readFile(outside), before);
  });
});
