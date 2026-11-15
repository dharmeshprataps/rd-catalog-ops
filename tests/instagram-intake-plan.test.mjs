import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildIntakePlan, exportIntakePlan, main } from '../scripts/instagram-intake-plan.mjs';

function batch() {
  return { id: 'analyzed-test', status: 'review-required', analysis: { status: 'complete', productCount: 1 }, seller: { name: 'PRIVATE SELLER', whatsappNumber: 'PRIVATE CONTACT' }, sourcePosts: [{ id: 'ig-shortcode', url: 'https://www.instagram.com/reel/shortcode/', caption: '₹999, silk, available in M; PRIVATE CAPTION' }], items: [{ id: 'garment-a', state: 'needs-seller-review', title: 'Observed red ensemble', source: { sourcePostIds: ['ig-shortcode'], sourceUnitIds: ['ig-shortcode:1'] }, design: { category: 'Ensemble', colour: 'Red', silhouette: 'Full flared skirt', embroidery: 'Raised-looking ornament', extra: 'PRIVATE DESIGN' }, facts: { price: { value: '999', status: 'seller-confirmed' }, fabric: { value: 'silk', status: 'seller-confirmed' }, availability: { value: 'in-stock', status: 'seller-confirmed' } }, media: [{ kind: 'instagram-reel', sourcePostId: 'ig-shortcode', url: 'https://instagram.com/reel/shortcode/?tracking=PRIVATE' }], notes: ['PRIVATE NOTES'], audit: [{ secret: 'PRIVATE AUDIT' }] }] };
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
  assert.deepEqual(Object.keys(request.draft).sort(), ['category', 'colour', 'description', 'title']);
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
