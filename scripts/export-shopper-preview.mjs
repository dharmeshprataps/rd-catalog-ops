#!/usr/bin/env node
import { copyFile, lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { canonicalInstagramUrl, validBatchId, validateLocalVideo, verifiedVideo } from './lib/instagram.mjs';
import { inspectImage } from './lib/tryon.mjs';

const DESIGN_FIELDS = ['category', 'colour', 'silhouette', 'neckline', 'sleeves', 'embroidery', 'motifPlacement', 'hem', 'dupattas'];
const PHOTO_KINDS = new Set(['source-photo', 'product-image', 'model-image']);
const safeText = (value, max = 4000) => typeof value === 'string' ? value.slice(0, max) : Array.isArray(value) ? value.filter((v) => typeof v === 'string').join(' · ').slice(0, max) : '';
const inside = (directory, file) => file.startsWith(directory + path.sep);

/** Export only public shopper data and its exact referenced assets, never the operator app. */
export async function exportShopperPreview({ root, batchId, outDir, videoValidator = validateLocalVideo } = {}) {
  root = await realpath(root); validBatchId(batchId);
  outDir = path.resolve(outDir);
  const sitesRoot = path.join(root, 'workspace', 'sites');
  if (!inside(sitesRoot, outDir) || path.basename(outDir) !== 'dist') throw new Error('Preview output must be a dedicated workspace/sites/<site>/dist directory.');
  await mkdir(outDir, { recursive: true });
  if (await realpath(outDir) !== outDir) throw new Error('Preview output must not use symlinked directories.');
  const existing = await readdir(outDir);
  if (existing.length) {
    for (const name of existing) {
      const entry = await lstat(path.join(outDir, name));
      if (entry.isSymbolicLink() || (name === 'media' ? !entry.isDirectory() : !entry.isFile())) throw new Error('Preview output entries must not be symlinks or special files.');
    }
    const marker = JSON.parse(await readFile(path.join(outDir, '.preview-build.json'), 'utf8').catch(() => 'null'));
    if (marker?.version !== 1 || marker.batchId !== batchId) throw new Error('Refusing to overwrite an unrelated preview output.');
    if (existing.some((name) => !['index.html', 'styles.css', 'app.js', 'contract.js', 'metrics.js', 'catalogue.json', 'media', '.preview-build.json'].includes(name))) throw new Error('Unexpected files in preview output; choose a clean directory.');
  }
  const batchDirectory = path.join(root, 'workspace', 'batches', batchId);
  if (await realpath(batchDirectory) !== batchDirectory) throw new Error('Collection directories must not be symlinked.');
  const batch = JSON.parse(await readFile(path.join(batchDirectory, 'batch.json'), 'utf8'));
  if (batch.analysis?.status !== 'complete') throw new Error('Publish only an analyzed collection, not raw intake posts.');
  const mediaRoot = await realpath(path.join(batchDirectory, 'media'));
  if (mediaRoot !== path.join(batchDirectory, 'media')) throw new Error('Source media directory must not be symlinked.');
  const assets = new Map();
  const sourcePosts = batch.sourcePosts || [];
  const addAsset = async (filename, kind, expectedHash) => {
    if (typeof filename !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,220}$/i.test(filename)) throw new Error('Invalid public asset filename.');
    if (assets.has(filename)) {
      if (assets.get(filename).kind !== kind) throw new Error('An asset cannot have conflicting roles.');
      if (expectedHash && assets.get(filename).sha256 !== expectedHash) throw new Error('A repeated video asset has conflicting verified source hashes.');
      return;
    }
    const file = await realpath(path.join(mediaRoot, filename));
    if (!inside(mediaRoot, file) || file !== path.join(mediaRoot, filename)) throw new Error('Public media must stay within the selected collection without symlinks.');
    const info = await stat(file);
    if (!info.isFile() || info.size > 25 * 1024 * 1024) throw new Error('Public assets must be regular files no larger than 25 MiB.');
    const bytes = await readFile(file);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (expectedHash && sha256 !== expectedHash) throw new Error('A video no longer matches its verified source.');
    if (kind === 'photo') {
      if (!/\.(jpg|jpeg|png|webp)$/i.test(filename)) throw new Error('Unsupported public photo format.');
      inspectImage(bytes);
    } else {
      if (!/\.mp4$/i.test(filename)) throw new Error('Public Reel assets must be verified MP4 files.');
      if (!verifiedVideo(await videoValidator(file))) throw new Error('A public Reel is not a verified playable video.');
    }
    assets.set(filename, { file, kind, bytes: info.size, sha256 });
  };
  const products = [];
  for (const item of batch.items || []) {
    const slug = safeText(item.slug || item.id, 160);
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(slug)) throw new Error('Invalid public product identifier.');
    const design = {};
    for (const field of DESIGN_FIELDS) if (safeText(item.design?.[field])) design[field] = safeText(item.design[field]);
    design.uncertainties = (item.design?.uncertainties || []).filter((v) => typeof v === 'string').map((v) => v.slice(0, 2000));
    const photos = [], reels = [];
    for (const media of item.media || []) {
      if (PHOTO_KINDS.has(media.kind) && media.filename) {
        await addAsset(media.filename, 'photo'); photos.push({ filename: media.filename });
      } else if (media.kind === 'instagram-reel') {
        const url = canonicalInstagramUrl(media.url);
        if (!url) throw new Error('A public Reel needs a valid original Instagram URL.');
        const reel = { url, mixedProducts: media.mixedProducts === true };
        if (media.filename) {
          const source = sourcePosts.find((post) => post.id === media.sourcePostId && canonicalInstagramUrl(post.url) === url);
          if (!source || !verifiedVideo(source.video) || source.video.filename !== media.filename) throw new Error('A public video must match its exact verified source post.');
          await addAsset(media.filename, 'video', source.video.sha256); reel.filename = media.filename;
        }
        reels.push(reel);
      }
    }
    if (!photos.length) throw new Error('Every public product needs an original garment photo.');
    products.push({ id: slug, slug, title: safeText(item.title, 180), design, price: item.facts?.price?.status === 'seller-confirmed' ? safeText(item.facts.price.value, 200) || null : null, photos, reels });
  }
  if (!products.length) throw new Error('Cannot publish an empty collection.');
  const publicData = {
    seller: { name: safeText(batch.seller?.name, 180), handle: safeText(batch.seller?.handle, 30) },
    notice: 'Independent, read-only catalogue demonstration using original seller media. Garment descriptions are AI observations, not seller-confirmed facts. Confirm prices, sizes, fabric and availability with the seller. Photo uploads and image generation are not connected in this shared preview.',
    products,
  };
  const outputMedia = path.join(outDir, 'media');
  await mkdir(outputMedia, { recursive: true });
  if (await realpath(outputMedia) !== outputMedia) throw new Error('Preview media output must not be a symlink.');
  for (const filename of await readdir(outputMedia)) {
    if (!assets.has(filename)) throw new Error('Preview contains media not referenced by this collection.');
    const entry = await lstat(path.join(outputMedia, filename));
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Preview asset output must be a regular file without symlinks.');
  }
  for (const filename of ['index.html', 'app.js', 'styles.css', 'contract.js', 'metrics.js']) await copyFile(path.join(root, 'preview', filename), path.join(outDir, filename));
  for (const [filename, asset] of assets) await copyFile(asset.file, path.join(outputMedia, filename));
  await writeFile(path.join(outDir, 'catalogue.json'), JSON.stringify(publicData, null, 2).replace(/</g, '\\u003c') + '\n');
  await writeFile(path.join(outDir, '.preview-build.json'), JSON.stringify({ version: 1, batchId }) + '\n');
  return { outDir, products: products.length, reelReferences: products.reduce((n, item) => n + item.reels.length, 0), photoAssets: [...assets.values()].filter((asset) => asset.kind === 'photo').length, videoAssets: [...assets.values()].filter((asset) => asset.kind === 'video').length, assetBytes: [...assets.values()].reduce((sum, asset) => sum + asset.bytes, 0) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [batchId, outDir, ...extra] = process.argv.slice(2);
    if (!batchId || !outDir || extra.length) throw new Error('Usage: node scripts/export-shopper-preview.mjs BATCH_ID OUTPUT_DIST');
    console.log(JSON.stringify(await exportShopperPreview({ root: process.cwd(), batchId, outDir })));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
