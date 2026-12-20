// Offline preflight for the retained pilot. Emits a manifest only after every referenced file passes.
import { createHash } from 'node:crypto';
import { open, readFile, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildIntakePlan } from './instagram-intake-plan.mjs';
import { canonicalInstagramUrl, cleanSourcePhoto, validateLocalVideo, verifiedVideo } from './lib/instagram.mjs';

const captureBatch = 'prateekandchander-latest-100-2026-11-14';
const analyzedBatch = 'prateekandchander-pipeline-proof-2026-11-14';
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));

async function mediaHash(directory, filename) {
  if (typeof filename !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,220}$/i.test(filename)) throw Error('Invalid media filename.');
  const file = path.join(directory, filename);
  if (await realpath(file) !== file) throw Error('Media must be an original regular file.');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size || stat.size > 25 * 1024 * 1024) throw Error('Invalid media size or type.');
    return createHash('sha256').update(await handle.readFile()).digest('hex');
  } finally { await handle.close(); }
}

export async function auditRetainedSample(root = process.cwd()) {
  const workspace = path.join(await realpath(root), 'workspace');
  const sampleDir = path.join(workspace, 'sites/approved-sample-assets/dist');
  const captureDir = path.join(workspace, 'batches', captureBatch);
  const [marker, sample, analysis, capture] = await Promise.all([
    readJson(path.join(sampleDir, '.preview-build.json')), readJson(path.join(sampleDir, 'catalogue.json')),
    readJson(path.join(workspace, 'batches', analyzedBatch, 'batch.json')), readJson(path.join(captureDir, 'batch.json'))
  ]);
  if (marker.batchId !== analyzedBatch || analysis.id !== analyzedBatch || capture.id !== captureBatch ||
      [sample, analysis, capture].some(batch => batch.seller?.handle !== 'prateekandchander')) throw Error('Pilot identities differ.');
  const plan = buildIntakePlan(analysis);
  const sampleProducts = new Map(sample.products.map(product => [product.id, product]));
  if (sampleProducts.size !== sample.products.length || sampleProducts.size !== plan.provenance.length) throw Error('Product sets differ.');
  const unitsSeen = new Set();
  const verified = new Map();
  const products = [];
  for (const identity of plan.provenance) {
    const product = sampleProducts.get(identity.itemId);
    if (!product || !identity.sourceUnitIds.length) throw Error('Missing stable garment identity.');
    for (const unit of identity.sourceUnitIds) {
      if (unitsSeen.has(unit)) throw Error('Garment unit belongs to multiple products.');
      unitsSeen.add(unit);
    }
    const sourceIds = new Set();
    for (const reel of product.reels) {
      const url = canonicalInstagramUrl(reel.url);
      const matches = capture.sourcePosts.filter(post => canonicalInstagramUrl(post.url) === url && post.status === 'captured');
      if (!url || matches.length !== 1) throw Error('Original source is ambiguous or missing.');
      const post = matches[0];
      if (post.id !== 'ig-' + post.shortcode || url.split('/').filter(Boolean).at(-1) !== post.shortcode) throw Error('Capture identity differs.');
      sourceIds.add(post.id);
      if (verified.has(url)) {
        if (verified.get(url).sampleVideo !== reel.filename) throw Error('Conflicting video reference.');
        continue;
      }
      const video = post.video;
      if (!verifiedVideo(video) || canonicalInstagramUrl(video.sourceUrl) !== url) throw Error('Missing video verification.');
      const originalMedia = path.join(captureDir, 'media');
      const sampleMedia = path.join(sampleDir, 'media');
      const sampleVideoHash = await mediaHash(sampleMedia, reel.filename);
      if (sampleVideoHash !== video.sha256 || await mediaHash(originalMedia, video.filename) !== video.sha256) throw Error('Video bytes differ.');
      if (!verifiedVideo(await validateLocalVideo(path.join(sampleMedia, reel.filename)))) throw Error('Video failed to decode.');
      const photos = [];
      for (const image of post.images.filter(image => cleanSourcePhoto(image) && image.origin === 'instagram-rendered-media')) {
        if (await mediaHash(originalMedia, image.filename) !== image.sha256) throw Error('Original photo bytes differ.');
        photos.push({ original: image.filename, sha256: image.sha256 });
      }
      verified.set(url, { id: post.id, url, sampleVideo: reel.filename, videoSha256: sampleVideoHash, photos });
    }
    const unitSources = new Set(identity.sourceUnitIds.map(unit => unit.split(':')[0]));
    if (sourceIds.size !== identity.sourcePostIds.length || sourceIds.size !== unitSources.size ||
        identity.sourcePostIds.some(id => !sourceIds.has(id) || !unitSources.has(id))) throw Error('Product source set differs.');
    const photos = [];
    for (const photo of product.photos) {
      const sha256 = await mediaHash(path.join(sampleDir, 'media'), photo.filename);
      const matches = [...verified.values()].filter(source => sourceIds.has(source.id) && source.photos.some(image => image.sha256 === sha256));
      if (matches.length !== 1) throw Error('Sample photo must match a captured original from exactly one linked source.');
      photos.push({ filename: photo.filename, sha256, sourceId: matches[0].id });
    }
    if (!photos.length) throw Error('No verified photo for this product.');
    products.push({ sampleId: product.id, requestId: identity.requestId, sourceUnitIds: identity.sourceUnitIds, photos });
  }
  // A shared Reel proves the post, not which garment its poster represents.
  const usersBySource = new Map();
  for (const product of products) for (const unit of product.sourceUnitIds) {
    const id = unit.split(':')[0];
    if (!usersBySource.has(id)) usersBySource.set(id, new Set());
    usersBySource.get(id).add(product.sampleId);
  }
  for (const product of products) {
    const mixedSources = sampleProducts.get(product.sampleId).reels
      .filter(reel => reel.mixedProducts).map(reel => verified.get(canonicalInstagramUrl(reel.url)).id);
    for (const photo of product.photos) {
      photo.sharedPost = usersBySource.get(photo.sourceId).size > 1 || mixedSources.includes(photo.sourceId);
    }
    product.needsIndividualCoverReview = product.photos.every(photo => photo.sharedPost);
  }
  return { analyzedBatch, captureBatch, products, sources: [...verified.values()] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const manifest = await auditRetainedSample();
  console.log(JSON.stringify(manifest, null, 2));
}
