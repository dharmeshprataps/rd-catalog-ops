import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildIntakePlan, exportIntakePlan, main } from '../scripts/instagram-intake-plan.mjs';

function batch() {
  return { id: 'analyzed-test', status: 'review-required', analysis: { status: 'complete', productCount: 1 }, seller: { name: 'PRIVATE SELLER', whatsappNumber: 'PRIVATE CONTACT' }, sourcePosts: [{ id: 'ig-shortcode', url: 'https://www.instagram.com/reel/shortcode/', caption: '₹999, silk, available in M; PRIVATE CAPTION' }], items: [{ id: 'garment-a', state: 'needs-seller-review', title: 'Observed red ensemble', source: { sourcePostIds: ['ig-shortcode'], sourceUnitIds: ['ig-shortcode:1'] }, design: { category: 'Ensemble', colour: 'Red', silhouette: 'Full flared skirt', embroidery: 'Raised-looking ornament', extra: 'PRIVATE DESIGN' }, facts: { price: { value: '999', status: 'seller-confirmed' }, fabric: { value: 'silk', status: 'seller-confirmed' }, availability: { value: 'in-stock', status: 'seller-confirmed' } }, media: [{ kind: 'instagram-reel', sourcePostId: 'ig-shortcode', url: 'https://instagram.com/reel/shortcode/?tracking=PRIVATE' }], notes: ['PRIVATE NOTES'], audit: [{ secret: 'PRIVATE AUDIT' }] }] };
}
function multiGarmentProfile() {
  const value = batch(), template = value.items[0];
  value.sourcePosts = Array.from({ length: 100 }, (_, index) => ({ id: `ig-source-${index}`, url: `https://www.instagram.com/reel/Source${index}/` }));
  value.items = value.sourcePosts.flatMap((post, index) => Array.from({ length: 4 }, (_, unit) => ({
    ...structuredClone(template), id: `garment-${index}-${unit + 1}`,
    source: { sourcePostIds: [post.id], sourceUnitIds: [`${post.id}:${unit + 1}`] },
    media: [{ kind: 'instagram-reel', sourcePostId: post.id, url: post.url }]
  })));
  value.analysis.productCount = value.items.length;
  return value;
}
async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'rd-intake-plan-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const value = batch();
  const directory = path.join(root, 'workspace', 'batches', value.id);
  await mkdir(directory, { recursive: true });
  const save = () => writeFile(path.join(directory, 'batch.json'), JSON.stringify(value));
  await save();
  return { root, value, directory, save, outFile: 'workspace/plans/private-intake.json' };
}
test('analyzed projection has a strict request allowlist and never confirms commercial caption facts', () => {
  const plan = buildIntakePlan(batch(), { shopSlug: 'target-shop' });
  assert.equal(plan.schema, 'rdai.instagram-intake-plan'); assert.equal(plan.version, 1); assert.equal(plan.commercialFacts, 'unconfirmed'); assert.equal(plan.requiresOwnerReview, true);
  assert.equal(plan.shopSlug, 'target-shop');
  const request = plan.requests[0];
  assert.deepEqual(Object.keys(request).sort(), ['draft', 'requestId', 'source']);
  assert.deepEqual(Object.keys(request.draft).sort(), ['category', 'colour', 'description', 'title','work']);
  assert.equal(request.source.url, 'https://www.instagram.com/reel/shortcode/');
  assert.match(request.source.unitKey, /^[a-f0-9]{64}$/); assert.match(request.requestId, /^[a-f0-9-]{36}$/);
  assert.match(request.draft.description, /Visual observations only/);
  assert.equal(plan.provenance[0].coverRequired, true);
  const raw = JSON.stringify(plan);
  for (const hidden of ['PRIVATE', '999', 'silk', 'in-stock', 'factsConfirmed', 'photoMediaId', '<html', 'styles.css', 'app.js']) assert(!raw.includes(hidden), hidden);
});
test('two distinct outfits in one Reel remain distinct canonical source units', () => {
  const value = batch();
  const second = structuredClone(value.items[0]); second.id = 'garment-b'; second.source.sourceUnitIds = ['ig-shortcode:2']; value.items.push(second); value.analysis.productCount = 2;
  const plan = buildIntakePlan(value);
  assert.equal(plan.requests.length, 2); assert.equal(plan.requests[0].source.url, plan.requests[1].source.url);
  assert.notEqual(plan.requests[0].source.unitKey, plan.requests[1].source.unitKey); assert.notEqual(plan.requests[0].requestId, plan.requests[1].requestId);
});
test('unit and request identities are stable after source-unit ordering changes; fallback uses canonical product identity', () => {
  const value = batch(); value.items[0].source.sourceUnitIds.push('ig-other:1');
  const first = buildIntakePlan(value); value.items[0].source.sourceUnitIds.reverse();
  assert.deepEqual(buildIntakePlan(value), first);
  delete value.items[0].source.sourceUnitIds;
  const fallback = buildIntakePlan(value); assert.deepEqual(buildIntakePlan(structuredClone(value)), fallback);
  value.items[0].id = 'different-outfit'; assert.notEqual(buildIntakePlan(value).requests[0].source.unitKey, fallback.requests[0].source.unitKey);
});
test('pending analysis, unknown batch states, raw items and oversized plans are rejected', () => {
  for (const update of [value => { value.analysis.status = 'pending'; }, value => { value.status = 'unknown'; }, value => { value.items[0].state = 'needs-analysis'; }, value => { value.items = Array(101).fill(value.items[0]); }]) {
    const value = batch(); update(value); assert.throws(() => buildIntakePlan(value));
  }
});
test('paired worker can project four distinct garments from each of 100 posts without collapsing source units', () => {
  const value = multiGarmentProfile();
  assert.throws(() => buildIntakePlan(value), /1–100/);
  const plan = buildIntakePlan(value, { shopSlug: 'paired-shop', maxProducts: 400 });
  assert.equal(plan.requests.length, 400); assert.equal(plan.provenance.length, 400);
  assert.equal(new Set(plan.requests.map(request => request.requestId)).size, 400);
  assert.equal(new Set(plan.requests.map(request => request.source.unitKey)).size, 400);
  assert.equal(new Set(plan.requests.map(request => request.source.url)).size, 100);
  for (let post = 0; post < 100; post++) {
    const outfits = plan.provenance.slice(post * 4, post * 4 + 4);
    assert.deepEqual(outfits.map(row => row.sourceUnitIds[0]), [1, 2, 3, 4].map(unit => `ig-source-${post}:${unit}`));
  }
  for (const request of plan.requests) {
    assert.equal(request.draft.price, undefined); assert.equal(request.draft.fabric, undefined);
    assert.equal(request.draft.factsConfirmed, undefined);
  }
  assert.deepEqual(buildIntakePlan(structuredClone(value), { shopSlug: 'paired-shop', maxProducts: 400 }), plan);
});
test('worker product and byte limits stay bounded; arbitrary product limits cannot expand the contract', () => {
  const value = multiGarmentProfile();
  value.items.push({ ...structuredClone(value.items[0]), id: 'garment-401' }); value.analysis.productCount = 401;
  assert.throws(() => buildIntakePlan(value, { maxProducts: 400 }), /1–400/);
  for (const maxProducts of [0, 101, 399, 401, Infinity, '400', null]) assert.throws(() => buildIntakePlan(batch(), { maxProducts }), /100 or 400/);
  const oversized = multiGarmentProfile();
  for (const item of oversized.items) { item.design.silhouette = '绣'.repeat(1200); item.design.embroidery = '绣'.repeat(1200); }
  assert.throws(() => buildIntakePlan(oversized, { maxProducts: 400 }), /too large/);
});
test('CLI and file adapter do not expose the larger paired-worker limit', async t => {
  const f = await fixture(t), larger = multiGarmentProfile();
  larger.id = f.value.id;
  await writeFile(path.join(f.directory, 'batch.json'), JSON.stringify(larger));
  await assert.rejects(exportIntakePlan({ root: f.root, batchId: larger.id, outFile: f.outFile, maxProducts: 400 }), /1–100/);
  await assert.rejects(main(['--batch', larger.id, '--out', f.outFile, '--max-products', '400'], { root: f.root, log: () => {} }), /Usage/);
  await assert.rejects(stat(path.join(f.root, f.outFile)), /ENOENT/);
});
test('duplicate canonical identity and duplicate unit grouping fail instead of collapsing outfits', () => {
  const value = batch(); value.items.push(structuredClone(value.items[0])); value.analysis.productCount = 2;
  assert.throws(() => buildIntakePlan(value), /Duplicate canonical/);
  value.items[1].id = 'garment-b'; assert.throws(() => buildIntakePlan(value), /same Instagram garment unit/);
});
test('unsafe descriptive HTML and foreign or mismatched source references fail closed', () => {
  for (const update of [value => { value.items[0].title = '<script>layout()</script>'; }, value => { value.items[0].media[0].url = 'https://example.com/reel/shortcode/'; }, value => { value.items[0].media[0].sourcePostId = 'ig-unrelated'; }]) {
    const value = batch(); update(value); assert.throws(() => buildIntakePlan(value));
  }
});
test('CLI writes only a private explicit JSON artifact and reports counts', async t => {
  const f = await fixture(t), logs = [];
  const result = await main(['--batch', f.value.id, '--out', f.outFile, '--shop', 'target-shop'], { root: f.root, log: value => logs.push(value) });
  assert.deepEqual(result, { requests: 1, requiresOwnerReview: 1, mediaUploads: 0, published: 0 });
  assert.equal(logs.length, 1); assert.deepEqual(JSON.parse(logs[0]), result);
  assert.equal((await stat(path.join(f.root, f.outFile))).mode & 0o777, 0o600);
  const plan = JSON.parse(await readFile(path.join(f.root, f.outFile), 'utf8')); assert.equal(plan.requests.length, 1);
  await assert.rejects(exportIntakePlan({ root: f.root, batchId: f.value.id, outFile: f.outFile }), /EEXIST/);
});
test('path traversal, foreign destinations, frontend output and oversized path names are rejected', async t => {
  const f = await fixture(t);
  for (const outFile of ['workspace/../outside.json', '/tmp/outside-intake.json', 'workspace/app.js', 'workspace/' + 'a'.repeat(4100) + '.json']) await assert.rejects(exportIntakePlan({ root: f.root, batchId: f.value.id, outFile }));
  await assert.rejects(exportIntakePlan({ root: f.root, batchId: '../bad', outFile: f.outFile }));
});
test('symlinked batch files and output parents cannot escape workspace', async t => {
  const f = await fixture(t);
  const foreign = path.join(f.root, 'outside.json'); await writeFile(foreign, JSON.stringify(f.value));
  await rm(path.join(f.directory, 'batch.json')); await symlink(foreign, path.join(f.directory, 'batch.json'));
  await assert.rejects(exportIntakePlan({ root: f.root, batchId: f.value.id, outFile: f.outFile }));
  await rm(path.join(f.directory, 'batch.json')); await f.save();
  await mkdir(path.join(f.root, 'outside')); await symlink(path.join(f.root, 'outside'), path.join(f.root, 'workspace', 'plans'));
  await assert.rejects(exportIntakePlan({ root: f.root, batchId: f.value.id, outFile: f.outFile }), /symlinks/);
});
test('oversized input is rejected before parsing and batch directory identity must match', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.directory, 'batch.json'), ' '.repeat(8 * 1024 * 1024 + 1));
  await assert.rejects(exportIntakePlan({ root: f.root, batchId: f.value.id, outFile: f.outFile }), /8 MiB/);
  f.value.id = 'wrong-batch'; await f.save();
  await assert.rejects(exportIntakePlan({ root: f.root, batchId: 'analyzed-test', outFile: f.outFile }), /identity/);
});
