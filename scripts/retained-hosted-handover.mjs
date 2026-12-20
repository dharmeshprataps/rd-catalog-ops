// Prepare and explicitly stage the audited retained pilot; default execution is offline.
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open, readFile, realpath, stat, mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {auditRetainedSample} from './audit-retained-sample.mjs';
import {validateLocalVideo, verifiedVideo} from './lib/instagram.mjs';
import {loadBridgeSettings} from './mac-tryon-bridge.mjs';
import {inspectMedia} from '../v2/server/media.mjs';

export const RETAINED_ORIGIN = 'https://rdai-prateek-chander-preview.magic-flame-0058.chatgpt.site';
export const RETAINED_SHOP = '3d16ce8b-473d-4fb4-a0c0-55e53b96d5bf';
export const RETAINED_OWNER = 'dced0e97-3240-4130-bdc1-1729e991d7cd';
const ENDPOINT = '/api/v2/operator/retained-handover';
const repository = fileURLToPath(new URL('../', import.meta.url));
const HASH = /^[a-f0-9]{64}$/, UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const hash = value => createHash('sha256').update(value).digest('hex');

async function readOriginal(file) {
  if (await realpath(file) !== file) throw Error('Retained media must be original regular files.');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || !info.size || info.size > 25 * 1024 * 1024) throw Error('Retained media exceeds its file limit.');
    return await handle.readFile();
  } finally { await handle.close(); }
}

function qualitativeNotes(look) {
  const notes = ['silhouette', 'neckline', 'sleeves'].flatMap(key => {
    const value = look.design?.[key];
    return typeof value === 'string' && value.trim() ? [key[0].toUpperCase() + key.slice(1) + ': ' + value.trim()] : [];
  });
  const result = notes.length ? 'Unconfirmed visual observations from the retained source image. ' + notes.join(' ') : '';
  if (result.length > 1000) throw Error('Retained qualitative observations need review before handover.');
  return result;
}

function retainedDescription(look) {
  const fields = [['category', 'Category'], ['colour', 'Colour'], ['silhouette', 'Silhouette'], ['neckline', 'Neckline'],
    ['sleeves', 'Sleeves'], ['embroidery', 'Embellishment'], ['motifPlacement', 'Motif placement'], ['hem', 'Hem'], ['dupattas', 'Dupatta']];
  const observations = fields.flatMap(([key, label]) => {
    const value = look.design?.[key];
    return typeof value === 'string' && value.trim() ? [label + ': ' + value.trim()] : [];
  });
  const uncertainties = Array.isArray(look.design?.uncertainties) ? look.design.uncertainties.filter(value => typeof value === 'string' && value.trim()).map(value => '- ' + value.trim()) : [];
  const result = 'Unconfirmed visual description inferred from the retained source images.\n\n' + observations.join('\n') + (uncertainties.length ? '\n\nUncertainties:\n' + uncertainties.join('\n') : '');
  if (result.length > 4000) throw Error('Retained garment observations need review before handover.');
  return result;
}

/** Returns metadata and private file locations separately. No file bytes enter the manifest. */
export async function buildRetainedHandover(root = repository, {optional = false} = {}) {
  root = await realpath(root);
  const directory = path.join(root, 'workspace/sites/approved-sample-assets/dist');
  try { await stat(path.join(directory, '.preview-build.json')); }
  catch (error) { if (optional && error.code === 'ENOENT') return {manifest: null, files: new Map()}; throw error; }
  const audit = await auditRetainedSample(root);
  const catalogue = JSON.parse(await readFile(path.join(directory, 'catalogue.json'), 'utf8'));
  const looks = new Map(catalogue.products.map(product => [product.id, product]));
  const files = new Map(), assets = [];
  const add = async (filename, shortcode, expectedHash, video = false) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,220}$/.test(filename || '') || !HASH.test(expectedHash)) throw Error('Invalid retained media reference.');
    const file = path.join(directory, 'media', filename), bytes = await readOriginal(file);
    if (hash(bytes) !== expectedHash) throw Error('Retained media changed after its identity audit.');
    const metadata = inspectMedia(bytes);
    if (metadata.kind !== (video ? 'video' : 'photo')) throw Error('Retained media type differs from its audited source.');
    let proof;
    if (video) {
      proof = await validateLocalVideo(file);
      if (!verifiedVideo(proof) || !Number.isInteger(proof.frameCount) || proof.width !== metadata.width || proof.height !== metadata.height || proof.bytes !== bytes.length || hash(await readOriginal(file)) !== expectedHash)
        throw Error('Retained video no longer matches its complete decoding proof.');
    }
    const asset = {sha256: expectedHash, shortcode, kind: metadata.kind, mimeType: metadata.mimeType, byteSize: bytes.length,
      width: metadata.width, height: metadata.height, durationMs: video ? Math.round(proof.durationSeconds * 1000) : null,
      verification: video ? 'ffprobe-frames-v1' : 'instagram-rendered-media-v1', ...(video ? {frameCount: proof.frameCount} : {})};
    const old = assets.find(entry => entry.sha256 === asset.sha256);
    if (old) {
      if (JSON.stringify(old) !== JSON.stringify(asset)) throw Error('One retained file has conflicting source identities.');
      return;
    }
    assets.push(asset);
    files.set(expectedHash, {file, filename});
  };
  for (const source of audit.sources) {
    const shortcode = source.id.slice(3);
    for (const photo of audit.products.flatMap(product => product.photos).filter(photo => photo.sourceId === source.id))
      await add(photo.filename, shortcode, photo.sha256);
    await add(source.sampleVideo, shortcode, source.videoSha256, true);
  }
  const garments = audit.products.map(product => {
    const look = looks.get(product.sampleId);
    if (!look || typeof look.title !== 'string' || !look.title.trim() || look.title.length > 180) throw Error('The retained garment description changed.');
    const sources = audit.sources.filter(source => product.sourceUnitIds.some(unit => unit.startsWith(source.id + ':')));
    return {sampleId: product.sampleId, requestId: product.requestId, title: look.title,
      description: retainedDescription(look),
      sources: sources.map(source => ({shortcode: source.id.slice(3), videoHash: source.videoSha256,
        units: product.sourceUnitIds.filter(unit => unit.startsWith(source.id + ':')).map(unit => Number(unit.split(':')[1]))})),
      photos: product.photos.map(photo => ({shortcode: photo.sourceId.slice(3), hash: photo.sha256, sharedPost: photo.sharedPost})),
      measurementNotes: qualitativeNotes(look)};
  });
  const content = {schemaVersion: 1, shopId: RETAINED_SHOP, accountId: RETAINED_OWNER,
    sources: audit.sources.map(source => ({shortcode: source.id.slice(3), url: source.url})), assets, garments};
  const manifest = {...content, auditId: hash(JSON.stringify(content))};
  return {manifest, files};
}

/** Write only deployment-private metadata. Missing optional pilot fixtures produce null. */
export async function writeRetainedManifest(root = repository) {
  const prepared = await buildRetainedHandover(root, {optional: true});
  const output = path.join(root, 'platform/hosted/server/v2/retained-manifest.mjs');
  await mkdir(path.dirname(output), {recursive: true});
  await writeFile(output, '// Generated private deployment metadata; no media bytes or credentials.\nexport const retainedManifest = ' + JSON.stringify(prepared.manifest).replaceAll('<', '\\u003c') + ';\n', {mode: 0o600});
  return prepared;
}

async function responseJson(response) {
  const size = Number(response.headers.get('content-length') || 0);
  if (size > 128 * 1024) throw Error('The handover response exceeds its limit.');
  const reader = response.body?.getReader(), chunks = [];
  let total = 0;
  if (!reader) throw Error('The handover returned no acknowledgement.');
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 128 * 1024) { await reader.cancel(); throw Error('The handover response exceeds its limit.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let payload;
  try { payload = JSON.parse(Buffer.concat(chunks, total).toString('utf8')); }
  catch { throw Error('The handover did not return a valid acknowledgement.'); }
  if (!response.ok) {
    const code = typeof payload.error?.code === 'string' && /^[a-z_]{1,80}$/.test(payload.error.code) ? payload.error.code : 'request_failed';
    throw Error(`The retained handover stopped (${response.status}, ${code}). Existing saved content is preserved.`);
  }
  return payload;
}

/** This transport can contact only the exact existing production operation. */
export async function retainedTransport(root = repository, {fetch: fetcher = globalThis.fetch, settings} = {}) {
  settings ??= await loadBridgeSettings(root);
  const origin = settings.V2_SITE_ORIGIN || settings.TRYON_SITE_ORIGIN;
  const secret = settings.CATALOG_V2_WORKER_SECRET || settings.TRYON_BRIDGE_SECRET;
  if (origin !== RETAINED_ORIGIN || typeof secret !== 'string' || !/^[A-Za-z0-9_-]{48,256}$/.test(secret)) throw Error('Configure the exact retained-pilot Site connection in the private bridge settings.');
  return async body => {
    let response;
    try {
      response = await fetcher(RETAINED_ORIGIN + ENDPOINT, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
        headers: {authorization: 'Bearer ' + secret, ...(body instanceof FormData ? {} : {'content-type': 'application/json'})},
        body: body instanceof FormData ? body : JSON.stringify(body)});
    } catch { throw Error('The retained handover transfer could not finish. Reconcile the same idempotent request before continuing.'); }
    return responseJson(response);
  };
}

/** Transport injection permits a fully isolated test; CLI production calls require --apply. */
export async function stageRetainedHandover({manifest, files}, {send, onProgress = () => {}} = {}) {
  if (!manifest || manifest.shopId !== RETAINED_SHOP || manifest.accountId !== RETAINED_OWNER || typeof send !== 'function') throw Error('Use the audited retained pilot and a scoped handover transport.');
  const {auditId, ...content} = manifest;
  if (!HASH.test(auditId || '') || hash(JSON.stringify(content)) !== auditId) throw Error('The retained manifest changed.');
  const result = {auditId, shopId: RETAINED_SHOP, assets: [], garments: [], publicationRequested: false};
  for (const asset of manifest.assets) {
    const entry = files.get(asset.sha256);
    if (!entry) throw Error('Missing original retained media.');
    const bytes = await readOriginal(entry.file);
    if (hash(bytes) !== asset.sha256 || bytes.length !== asset.byteSize) throw Error('Original retained media changed before upload.');
    const form = new FormData();
    form.set('action', 'asset');
    form.set('auditId', auditId);
    form.set('sha256', asset.sha256);
    form.set('file', new Blob([bytes], {type: asset.mimeType}), entry.filename);
    const acknowledgement = await send(form);
    if (acknowledgement.auditId !== auditId || !UUID.test(acknowledgement.asset?.id || '') || acknowledgement.asset.validationStatus !== 'ready' || acknowledgement.source?.shortcode !== asset.shortcode)
      throw Error('The handover did not acknowledge the exact ready source asset.');
    result.assets.push({sha256: asset.sha256, assetId: acknowledgement.asset.id, reused: acknowledgement.reused === true});
    onProgress({stage: 'assets', completed: result.assets.length, total: manifest.assets.length});
  }
  for (const garment of manifest.garments) {
    const acknowledgement = await send({action: 'garment', auditId, sampleId: garment.sampleId});
    if (acknowledgement.auditId !== auditId || acknowledgement.sampleId !== garment.sampleId || !UUID.test(acknowledgement.productId || '')) throw Error('The handover did not acknowledge the exact private garment.');
    result.garments.push({sampleId: garment.sampleId, productId: acknowledgement.productId, reused: acknowledgement.reused === true});
    onProgress({stage: 'garments', completed: result.garments.length, total: manifest.garments.length});
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || args.some(arg => !['--apply', '--dry-run', '--write-manifest'].includes(arg))) throw Error('Use --dry-run (default), --write-manifest or --apply.');
    const prepared = args.includes('--write-manifest') ? await writeRetainedManifest() : await buildRetainedHandover();
    if (!prepared.manifest) throw Error('The retained pilot fixture is unavailable.');
    if (!args.includes('--apply')) console.log(JSON.stringify({dryRun: true, manifestWritten: args.includes('--write-manifest'), auditId: prepared.manifest.auditId, sources: prepared.manifest.sources.length, assets: prepared.manifest.assets.length, garments: prepared.manifest.garments.length}));
    else {
      const result = await stageRetainedHandover(prepared, {send: await retainedTransport(), onProgress: progress => console.log(JSON.stringify(progress))});
      const receipt = path.join(repository, 'workspace/retained-hosted-handover-receipt.json');
      await writeFile(receipt, JSON.stringify(result, null, 2), {mode: 0o600});
      console.log(JSON.stringify(result));
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
