#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const INPUT_LIMIT = 8 * 1024 * 1024;
const OUTPUT_LIMIT = 1024 * 1024;
const COMPLETE_BATCH_STATES = new Set(['review-required', 'private-draft', 'approved-for-publish', 'published']);
const PRODUCT_STATES = new Set(['needs-seller-review', 'approved-for-publish']);
const ID = /^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const inside = (directory, file) => file.startsWith(directory + path.sep);
function plain(value, max, field) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new Error(`Unsafe ${field}; intake plans contain plain descriptive text only.`);
  return value.trim().slice(0, max);
}
function identifier(value, field) {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error(`Invalid ${field}.`);
  return value;
}
function sortedIds(values, field) {
  if (values == null) return [];
  if (!Array.isArray(values) || values.length > 100) throw new Error(`Invalid ${field}.`);
  return [...new Set(values.map((value) => identifier(value, field)))].sort();
}
function canonicalSource(value) {
  if (typeof value !== 'string' || value.length > 500) throw new Error('A product needs a valid original Instagram Reel or post URL.');
  let url;
  try { url = new URL(value); } catch { throw new Error('A product needs a valid original Instagram Reel or post URL.'); }
  const match = /^\/(reel|p|tv)\/([A-Za-z0-9_-]{5,64})\/?$/.exec(url.pathname);
  if (url.protocol !== 'https:' || !['instagram.com', 'www.instagram.com'].includes(url.hostname) || url.username || url.password || url.port || !match) throw new Error('A product needs a valid original Instagram Reel or post URL.');
  return { url: `https://www.instagram.com/${match[1]}/${match[2]}/`, shortcode: match[2] };
}
function requestUuid(value) {
  const bytes = Buffer.from(sha256(value).slice(0, 32), 'hex');
  bytes[6] = (bytes[6] & 15) | 0x50;
  bytes[8] = (bytes[8] & 63) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Pure projection: analyzed garment identities become backend requests, never storefront files or confirmed selling facts. */
export function buildIntakePlan(batch, { shopSlug, maxProducts = 100 } = {}) {
  // The paired profile worker can collect up to four garment units per post.
  // Public file imports retain their existing 100-product / 1 MiB contract.
  if (![100, 400].includes(maxProducts)) throw new Error('Use a bounded intake product limit of 100 or 400.');
  if (!batch || typeof batch !== 'object' || Array.isArray(batch) || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,100}$/.test(batch.id || '')) throw new Error('Invalid analyzed batch.');
  if (!COMPLETE_BATCH_STATES.has(batch.status) || batch.analysis?.status !== 'complete') throw new Error('Export only a completed analyzed batch; unknown or pending batch states are not supported.');
  if (!Array.isArray(batch.items) || !batch.items.length || batch.items.length > maxProducts) throw new Error(`A plan requires 1–${maxProducts} canonical analyzed products.`);
  if (batch.analysis.productCount !== undefined && batch.analysis.productCount !== batch.items.length) throw new Error('The analyzed product count does not match the canonical products.');
  if (shopSlug !== undefined && !/^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/.test(shopSlug)) throw new Error('Invalid target shop slug.');
  if (batch.sourcePosts !== undefined && (!Array.isArray(batch.sourcePosts) || batch.sourcePosts.length > 100)) throw new Error('Invalid analyzed source posts.');
  const sources = new Map((batch.sourcePosts || []).map((post) => [post.id, post]));
  const identities = new Set(), sourceKeys = new Set();
  const requests = [], provenance = [];
  for (const item of batch.items) {
    if (!item || typeof item !== 'object' || !PRODUCT_STATES.has(item.state)) throw new Error('Every product must be a canonical analyzed product ready for seller review.');
    const itemId = identifier(item.id || item.slug, 'canonical product identity');
    if (identities.has(itemId)) throw new Error('Duplicate canonical product identity.');
    identities.add(itemId);
    const sourcePostIds = sortedIds(item.source?.sourcePostIds, 'source post identity');
    const sourceUnitIds = sortedIds(item.source?.sourceUnitIds, 'source garment unit identity');
    const media = item.media || [];
    if (!Array.isArray(media) || media.length > 200) throw new Error('Invalid product source references.');
    const candidates = [];
    for (const entry of media.filter((entry) => entry?.kind === 'instagram-reel')) {
      if (entry.sourcePostId && sourcePostIds.length && !sourcePostIds.includes(entry.sourcePostId)) throw new Error('A Reel reference does not belong to this canonical product.');
      candidates.push(canonicalSource(entry.url));
    }
    for (const postId of sourcePostIds) {
      const post = sources.get(postId);
      if (post?.url) candidates.push(canonicalSource(post.url));
    }
    if (!candidates.length) throw new Error(`Product ${itemId} has no valid Instagram source reference.`);
    candidates.sort((left, right) => left.url.localeCompare(right.url));
    const source = candidates[0];
    const unitKey = sha256(JSON.stringify(sourceUnitIds.length ? ['units', sourceUnitIds] : ['product', itemId, sourcePostIds]));
    const sourceKey = `${source.shortcode}:${unitKey}`;
    if (sourceKeys.has(sourceKey)) throw new Error('Two canonical products have the same Instagram garment unit identity. Resolve the grouping before exporting.');
    sourceKeys.add(sourceKey);
    const design = item.design || {};
    const draft = {};
    const title = plain(item.title || design.title, 160, 'title');
    const colour = plain(design.colour, 100, 'observed colour');
    const category = plain(design.category, 100, 'observed category');
    const descriptionParts = ['Visual observations only. Seller review and confirmation are required.'];
    for (const field of ['description', 'silhouette', 'neckline', 'sleeves', 'embroidery', 'motifPlacement', 'hem', 'dupattas']) {
      const value = plain(design[field], 1200, `observed ${field}`);
      if (value) descriptionParts.push(value);
    }
    if (title) draft.title = title;
    draft.description = descriptionParts.join(' ').slice(0, 2000);
    if (colour) draft.colour = colour;
    if (category) draft.category = category;
    if (design.embroidery) draft.work = plain(design.embroidery, 1200, 'observed embroidery').slice(0, 300);
    const requestId = requestUuid(JSON.stringify(['rdai-intake-v1', batch.id, sourceKey]));
    requests.push({ source: { kind: 'instagram-reel', url: source.url, unitKey }, draft, requestId });
    provenance.push({ requestId, itemId, sourcePostIds, sourceUnitIds, requiresOwnerReview: true, coverRequired: true });
  }
  const plan = { schema: 'rdai.instagram-intake-plan', version: 1, batchId: batch.id, ...(shopSlug ? { shopSlug } : {}), requiresOwnerReview: true, commercialFacts: 'unconfirmed', media: 'source-links-only; upload and review covers separately', requests, provenance };
  if (Buffer.byteLength(JSON.stringify(plan)) > (maxProducts === 400 ? 2 * OUTPUT_LIMIT : OUTPUT_LIMIT)) throw new Error('The intake plan is too large.');
  return plan;
}

async function checkDirectoryTree(workspace, target, create = false) {
  if (target !== workspace && !inside(workspace, target)) throw new Error('Plan paths must stay inside this project’s workspace.');
  let current = workspace;
  const relative = path.relative(workspace, target);
  for (const component of ['', ...(relative ? relative.split(path.sep) : [])]) {
    if (component) current = path.join(current, component);
    let info;
    try { info = await lstat(current); }
    catch (error) { if (!create || error.code !== 'ENOENT') throw error; await mkdir(current, { mode: 0o700 }); info = await lstat(current); }
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(current) !== current) throw new Error('Workspace plan paths cannot use symlinks or special files.');
  }
}
function safeOutput(root, outFile) {
  if (typeof outFile !== 'string' || !outFile || outFile.length > 4096 || /[<>\u0000-\u001f\u007f]/.test(outFile) || outFile.split(/[\\/]/).includes('..')) throw new Error('Provide a safe, explicit workspace JSON output file.');
  const result = path.resolve(root, outFile);
  if (path.extname(result) !== '.json' || !inside(path.join(root, 'workspace'), result)) throw new Error('Output must be an explicit .json file inside the project workspace.');
  return result;
}
/** File adapter has no network, browser, analysis, authentication, generation or publishing step. */
export async function exportIntakePlan({ root = process.cwd(), batchId, outFile, shopSlug } = {}) {
  root = await realpath(root);
  if (typeof batchId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,100}$/.test(batchId)) throw new Error('Invalid batch id.');
  const output = safeOutput(root, outFile);
  const workspace = path.join(root, 'workspace');
  const batchDirectory = path.join(workspace, 'batches', batchId);
  await checkDirectoryTree(workspace, batchDirectory);
  const file = await open(path.join(batchDirectory, 'batch.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
  let batch;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > INPUT_LIMIT) throw new Error('The analyzed batch must be a regular JSON file no larger than 8 MiB.');
    const bytes = await file.readFile();
    if (bytes.length > INPUT_LIMIT) throw new Error('The analyzed batch is too large.');
    batch = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } finally { await file.close(); }
  if (batch.id !== batchId) throw new Error('The batch identity does not match its workspace directory.');
  const plan = buildIntakePlan(batch, { shopSlug });
  await checkDirectoryTree(workspace, path.dirname(output), true);
  // Exclusive creation protects prior plans and unrelated workspace files; permissions keep this operator artifact private.
  const destination = await open(output, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await destination.writeFile(JSON.stringify(plan, null, 2) + '\n'); await destination.sync(); }
  finally { await destination.close(); }
  return { requests: plan.requests.length, requiresOwnerReview: plan.requests.length, mediaUploads: 0, published: 0 };
}

export async function main(args = process.argv.slice(2), { root = process.cwd(), log = console.log } = {}) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = { '--batch': 'batchId', '--out': 'outFile', '--shop': 'shopSlug' }[args[index]];
    if (!key || options[key] !== undefined || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Usage: node scripts/instagram-intake-plan.mjs --batch BATCH_ID --out workspace/FILE.json [--shop SHOP_SLUG]');
    options[key] = args[index + 1];
  }
  if (!options.batchId || !options.outFile) throw new Error('Use --batch and an explicit --out workspace JSON file.');
  const result = await exportIntakePlan({ root, ...options });
  log(JSON.stringify(result));
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
