/** Private, explicit-submit FASHN try-on jobs. Importing this module never calls a provider. */
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const API = 'https://api.fashn.ai/v1';
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 24 * 1024 * 1024;
const ID = /^[a-f0-9]{32}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TERMINAL = new Set(['completed', 'failed', 'submission-unknown', 'timed-out', 'deleted', 'expired']);
const CDN_HOSTS = new Set(['cdn.fashn.ai', 'media.fashn.ai']);

function problem(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function dimensionCheck(width, height) {
  if (!width || !height || width < 15 || height < 15 || width > 16384 || height > 16384 || width * height > 40_000_000 || width / height > 16 || height / width > 16) {
    throw problem('Image dimensions must be at least 15 × 15 pixels, within 40 megapixels and a 1:16 to 16:1 aspect ratio.');
  }
}

/** Check actual file signature and dimensions; file extensions and supplied MIME alone are not trusted. */
export function inspectImage(bytes, expectedType, maxBytes = MAX_UPLOAD_BYTES) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.length > maxBytes) throw problem('Image is empty, invalid, or exceeds the allowed file size.');
  let type;
  let width;
  let height;
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    if (bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.readUInt32BE(8) !== 13 || bytes.length < 45 || bytes.toString('ascii', bytes.length - 8, bytes.length - 4) !== 'IEND') throw problem('Invalid or truncated PNG image.');
    type = 'image/png';
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (bytes[0] === 255 && bytes[1] === 216 && bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217) {
    type = 'image/jpeg';
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 255) throw problem('Invalid JPEG image.');
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 0xDA || marker === 0xD9) break;
      if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
      if (offset + 2 > bytes.length) break;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) throw problem('Invalid or truncated JPEG image.');
      if ([0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF].includes(marker)) {
        if (length < 8) throw problem('Invalid JPEG dimensions.');
        height = bytes.readUInt16BE(offset + 3);
        width = bytes.readUInt16BE(offset + 5);
        break;
      }
      offset += length;
    }
  } else if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    if (bytes.readUInt32LE(4) + 8 !== bytes.length) throw problem('Invalid or truncated WebP image.');
    type = 'image/webp';
    const codec = bytes.toString('ascii', 12, 16);
    if (codec === 'VP8X' && bytes.length >= 30) {
      if (bytes[20] & 2) throw problem('Animated images are not supported.');
      width = 1 + bytes.readUIntLE(24, 3);
      height = 1 + bytes.readUIntLE(27, 3);
    } else if (codec === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9D && bytes[24] === 0x01 && bytes[25] === 0x2A) {
      width = bytes.readUInt16LE(26) & 0x3FFF;
      height = bytes.readUInt16LE(28) & 0x3FFF;
    } else if (codec === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2F) {
      const bits = bytes.readUInt32LE(21);
      width = (bits & 0x3FFF) + 1;
      height = ((bits >>> 14) & 0x3FFF) + 1;
    }
  }
  if (!type || (expectedType && type !== expectedType)) throw problem('Use a valid JPEG, PNG or non-animated WebP image matching its declared type.');
  dimensionCheck(width, height);
  return { type, width, height, sizeBytes: bytes.length };
}

function decodeImage(value, maxBytes = MAX_UPLOAD_BYTES) {
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes / 3) * 4 + 100) throw problem('Upload a JPEG, PNG or WebP image of at most 8 MB.', 413);
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2].length % 4 !== 0) throw problem('Upload must be a base64 JPEG, PNG or WebP image.');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.toString('base64') !== match[2]) throw problem('Invalid image encoding.');
  return { bytes, ...inspectImage(bytes, match[1], maxBytes) };
}

function cleanDescription(value) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, 1500) : '';
}

export function garmentPrompt(item) {
  const details = ['colour', 'silhouette', 'visibleDesign', 'fabric', 'work']
    .map((field) => item.facts?.[field])
    .filter((fact) => fact && ['observed', 'seller-confirmed'].includes(fact.status) && fact.value)
    .map((fact) => cleanDescription(fact.value));
  const renderDetail = (value) => {
    if (typeof value === 'string') return cleanDescription(value);
    if (Array.isArray(value)) return value.slice(0, 12).map(renderDetail).filter(Boolean).join('; ');
    return '';
  };
  const design = ['category', 'neckline', 'sleeves', 'embroidery', 'motifPlacement', 'hem', 'dupattas']
    .map((field) => {
      const description = renderDetail(item.design?.[field]);
      return description ? `${field}: ${description}.` : '';
    }).filter(Boolean).join(' ').slice(0, 12_000);
  const uncertainties = renderDetail(item.design?.uncertainties);
  return `Create a realistic fashion try-on of the person in the model image wearing the complete outfit in the product image. The model image is the identity reference: preserve that person's face, skin tone, hair, body proportions, pose, hands, background, lighting and camera perspective. The product image is the garment source of truth. Transfer every visible outfit piece together, including the blouse or top, skirt or trousers, dupatta or drapes, and any belt or waistband present. Preserve the exact garment colours, silhouette, neckline depth and shape, shoulder coverage, sleeve length, blouse hem, waist treatment, skirt flare, motif shapes and placement, embroidery bands, borders, and hem. Preserve the number, colour, translucency and placement of visible drapes. Render visible embroidery as dimensional threadwork, beads, stones and sequins where supported by the reference; do not flatten textured decoration into a generic print. Keep the original arrangement and scale of decorative panels, floral sections, medallions, latticework and border motifs. Do not add or remove garment pieces, invent sleeves, change a neckline, simplify borders or substitute a different decorative pattern. Use natural fabric folds and realistic contact shadows. Keep garment details visible wherever the person's supplied pose permits. Garment title: ${cleanDescription(item.title)}. Observed or seller-confirmed garment details: ${details.join(' ')}. Detailed visual analysis: ${design || 'Use the garment reference image.'} ${uncertainties ? `Uncertain or obscured details; do not invent confident claims from these: ${uncertainties}.` : ''} The reference image overrides these descriptions whenever a description is incomplete or uncertain.`;
}

async function readLimited(response, limit) {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > limit) throw problem('Provider response is too large.', 502);
  if (!response.body) throw problem('Provider returned an empty response.', 502);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw problem('Provider response is too large.', 502);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function publicJob(job) {
  return {
    id: job.id, status: job.status, batchId: job.batchId, itemSlug: job.itemSlug,
    createdAt: job.createdAt, updatedAt: job.updatedAt, expiresAt: job.expiresAt,
    model: 'tryon-max', generationMode: 'balanced', resolution: '1k', estimatedCredits: 2,
    ...(job.status === 'completed' ? { outputUrl: `/tryon-media/${job.id}/result.png`, resultUrl: `/tryon-media/${job.id}/result.png` } : {}),
    ...(job.message ? { message: job.message } : {}),
    ...(['failed', 'submission-unknown', 'timed-out'].includes(job.status) ? { error: job.message } : {})
  };
}

/**
 * Methods: config(), create(body), get(id), remove(id), media(id).
 * get() performs read-only provider status polling when due, recovering persisted jobs after restart.
 * apiKey is injected by the server; this module does not read environment files or expose the key.
 */
export function createTryonService({ root, getBatch, apiKey = '', fetchImpl = globalThis.fetch, now = Date.now, pollIntervalMs = 2500, requestTimeoutMs = 30_000, maxJobMs = 10 * 60_000, retentionMs = 24 * 60 * 60_000 } = {}) {
  if (!root || typeof getBatch !== 'function' || typeof fetchImpl !== 'function') throw new Error('Try-on service needs root, getBatch and fetch.');
  const store = path.join(root, 'workspace', 'tryon');
  const receipts = path.join(store, '.receipts');
  const locks = new Map();
  let initialized;
  let lastSweep = 0;
  const key = () => (typeof apiKey === 'function' ? apiKey() : apiKey)?.trim();
  const stamp = () => new Date(now()).toISOString();
  const folder = (id) => {
    if (!ID.test(id)) throw problem('Invalid try-on job id.');
    return path.join(store, id);
  };
  const receiptPath = (id) => path.join(receipts, `${id}.json`);
  const writeJson = async (file, value) => {
    const temp = `${file}.tmp`;
    await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
    await chmod(temp, 0o600);
    await rename(temp, file);
  };
  const save = async (job) => { job.updatedAt = stamp(); await writeJson(path.join(folder(job.id), 'job.json'), job); };
  const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
  const readJob = async (id) => {
    try { return await readJson(path.join(folder(id), 'job.json')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw problem('Try-on job could not be read.', 500);
      try { return await readJson(receiptPath(id)); }
      catch { throw problem('Try-on job not found.', 404); }
    }
  };
  const locked = async (id, operation) => {
    const previous = locks.get(id) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    locks.set(id, current);
    try { return await current; }
    finally { if (locks.get(id) === current) locks.delete(id); }
  };
  const removeFiles = async (job, status) => {
    const receipt = { id: job.id, inputHash: job.inputHash, status, createdAt: job.createdAt, updatedAt: stamp(), expiresAt: job.expiresAt };
    await writeJson(receiptPath(job.id), receipt);
    await rm(folder(job.id), { recursive: true, force: true });
    return receipt;
  };
  const initialize = async (forceSweep = false) => {
    initialized ||= (async () => { await mkdir(receipts, { recursive: true, mode: 0o700 }); await chmod(store, 0o700); await chmod(receipts, 0o700); })();
    await initialized;
    if (!forceSweep && now() - lastSweep < 60_000 && lastSweep) return;
    lastSweep = now();
    const entries = await readdir(store, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !ID.test(entry.name) || locks.has(entry.name)) continue;
      try {
        const job = await readJob(entry.name);
        if (Date.parse(job.expiresAt) <= now()) await locked(entry.name, () => removeFiles(job, 'expired'));
      } catch { /* A partial directory is never resubmitted. */ }
    }
  };
  const providerJson = async (pathname, options = {}) => {
    const response = await fetchImpl(`${API}${pathname}`, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(requestTimeoutMs),
      headers: { Authorization: `Bearer ${key()}`, 'content-type': 'application/json' }
    });
    if (!response.ok) throw Object.assign(problem(`FASHN returned HTTP ${response.status}.`, 502), { providerHttpStatus: response.status });
    const bytes = await readLimited(response, Math.ceil(MAX_OUTPUT_BYTES * 4 / 3) + 32_768);
    let body;
    try { body = JSON.parse(bytes.toString('utf8')); } catch { throw problem('FASHN returned an invalid response.', 502); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw problem('FASHN returned an invalid response.', 502);
    return body;
  };
  const download = async (source) => {
    if (source.startsWith('data:')) return decodeImage(source, MAX_OUTPUT_BYTES);
    let url;
    try { url = new URL(source); } catch { throw problem('FASHN returned an invalid output reference.', 502); }
    for (let redirect = 0; redirect <= 3; redirect++) {
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !CDN_HOSTS.has(url.hostname.toLowerCase())) throw problem('FASHN output was outside its approved image host.', 502);
      const response = await fetchImpl(url.href, { redirect: 'manual', signal: AbortSignal.timeout(requestTimeoutMs) });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location || redirect === 3) throw problem('FASHN output download could not be completed.', 502);
        url = new URL(location, url);
        continue;
      }
      if (!response.ok) throw problem('FASHN output download could not be completed.', 502);
      const bytes = await readLimited(response, MAX_OUTPUT_BYTES);
      return { bytes, ...inspectImage(bytes, undefined, MAX_OUTPUT_BYTES) };
    }
    throw problem('FASHN output download could not be completed.', 502);
  };
  const refresh = async (job) => {
    if (!['deleted', 'expired'].includes(job.status) && Date.parse(job.expiresAt) <= now()) return removeFiles(job, 'expired');
    if (TERMINAL.has(job.status)) return job;
    if (job.status === 'submitting' || !job.providerId) {
      job.status = 'submission-unknown';
      job.message = 'Submission outcome is uncertain. It will not be submitted again automatically; check provider history before starting another paid request.';
      await save(job);
      return job;
    }
    if (Date.parse(job.deadlineAt) <= now()) {
      job.status = 'timed-out';
      job.message = 'Provider processing exceeded the local polling deadline. No second request was submitted; this does not cancel an already accepted provider job.';
      await save(job);
      return job;
    }
    if (!key()) return { ...job, message: 'FASHN is not configured. Restore the server key to continue checking this existing job.' };
    if (job.nextPollAt > now()) return job;
    job.nextPollAt = now() + pollIntervalMs;
    let result;
    try { result = await providerJson(`/status/${encodeURIComponent(job.providerId)}`); }
    catch {
      job.message = 'Provider status is temporarily unavailable. Checking again will only poll this existing request.';
      await save(job);
      return job;
    }
    if (result.status === 'failed' || result.status === 'cancelled' || result.error) {
      job.status = 'failed';
      job.message = 'FASHN could not complete this try-on. Provider error details are withheld to protect your image and account.';
    } else if (result.status === 'completed') {
      const output = Array.isArray(result.output) ? result.output[0] : null;
      if (typeof output !== 'string') {
        job.status = 'failed';
        job.message = 'FASHN completed without a usable image. No additional request was submitted.';
      } else {
        try {
          const image = await download(output);
          await writeFile(path.join(folder(job.id), 'result'), image.bytes, { mode: 0o600 });
          job.resultType = image.type;
          job.status = 'completed';
          delete job.message;
          await rm(path.join(folder(job.id), 'person'), { force: true });
          await rm(path.join(folder(job.id), 'product'), { force: true });
        } catch {
          // Keep the prediction ID and retry only the read-only output retrieval, never /run.
          job.status = 'processing';
          job.message = 'The generated image is not yet available locally. Checking again retrieves this existing result without another generation charge.';
        }
      }
    } else if (['in_queue', 'starting', 'processing'].includes(result.status)) {
      job.status = ['in_queue', 'starting'].includes(result.status) ? 'queued' : 'processing';
      delete job.message;
    } else {
      job.message = 'FASHN returned an unrecognised status. Checking again will only inspect this existing request; no second generation will be submitted.';
    }
    await save(job);
    return job;
  };

  return {
    config() {
      return { enabled: Boolean(key()), provider: 'fashn', model: 'tryon-max', mode: 'balanced', generationMode: 'balanced', resolution: '1k', estimatedCredits: 2, numImages: 1, maxUploadBytes: MAX_UPLOAD_BYTES, requiresConsent: true, retentionHours: retentionMs / 3_600_000 };
    },
    async create(body) {
      if (!body || body.consent !== true) throw problem('Confirm permission to send your photo and this garment to FASHN for one paid try-on.');
      if (!UUID.test(body.requestId || '')) throw problem('A valid unique request id is required.');
      if (!/^[a-z0-9-]+$/i.test(body.batchId || '') || !/^[a-z0-9][a-z0-9-]*$/i.test(body.itemSlug || '')) throw problem('Select a valid catalogue item.');
      const person = decodeImage(body.personImage);
      const batch = await getBatch(body.batchId);
      const item = batch.items?.find((candidate) => candidate.slug === body.itemSlug);
      if (!item) throw problem('Catalogue item not found.', 404);
      if (item.tryOn?.eligible === false) throw problem(`This garment reference is unsuitable for try-on. ${cleanDescription(item.tryOn.reason) || 'Choose a clear image showing one complete outfit.'}`);
      const referenceFilename = item.tryOn?.sourceFilename;
      const hasSelectedReference = referenceFilename !== undefined && referenceFilename !== null;
      const allowedReference = (media) => ['source-photo', 'model-image', 'product-image'].includes(media.kind) && media.filename;
      if (hasSelectedReference && (typeof referenceFilename !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(referenceFilename))) throw problem('The selected try-on garment reference is invalid.');
      const source = item.media?.find((media) => allowedReference(media) && (!hasSelectedReference || media.filename === referenceFilename));
      if (hasSelectedReference && !source) throw problem('The selected try-on garment reference is no longer part of this catalogue item. Reanalyse or choose another garment.');
      if (!source || !/^[a-z0-9][a-z0-9._-]*$/i.test(source.filename)) throw problem('This item has no usable garment reference image.');
      const mediaRoot = await realpath(path.join(root, 'workspace', 'batches', body.batchId, 'media'));
      const filename = await realpath(path.join(mediaRoot, source.filename));
      if (!filename.startsWith(`${mediaRoot}${path.sep}`)) throw problem('Invalid garment image path.');
      if ((await stat(filename)).size > MAX_UPLOAD_BYTES) throw problem('Garment reference image exceeds 8 MB.');
      const productBytes = await readFile(filename);
      const product = inspectImage(productBytes);
      const prompt = garmentPrompt(item);
      const inputHash = createHash('sha256').update(body.batchId).update('\0').update(body.itemSlug).update('\0').update(person.bytes).update(productBytes).update(prompt).digest('hex');
      const id = createHash('sha256').update(body.requestId.toLowerCase()).digest('hex').slice(0, 32);
      await initialize();
      return locked(id, async () => {
        let existing;
        try { existing = await readJob(id); } catch (error) { if (error.statusCode !== 404) throw error; }
        if (existing) {
          if (existing.inputHash !== inputHash) throw problem('This request id has already been used with different inputs.', 409);
          return publicJob(await refresh(existing));
        }
        if (!key()) throw problem('FASHN is not configured on this server.', 503);
        try { await mkdir(folder(id), { mode: 0o700 }); }
        catch (error) { if (error.code === 'EEXIST') throw problem('This request already exists. Check its status; it will not be submitted twice.', 409); throw error; }
        const job = { version: 1, id, inputHash, batchId: body.batchId, itemSlug: body.itemSlug, createdAt: stamp(), updatedAt: stamp(), expiresAt: new Date(now() + retentionMs).toISOString(), deadlineAt: new Date(now() + maxJobMs).toISOString(), status: 'submitting', nextPollAt: now() + pollIntervalMs };
        await writeFile(path.join(folder(id), 'person'), person.bytes, { mode: 0o600 });
        await writeFile(path.join(folder(id), 'product'), productBytes, { mode: 0o600 });
        await writeJson(receiptPath(id), { id, inputHash, status: 'submission-unknown', createdAt: job.createdAt, updatedAt: job.updatedAt, expiresAt: job.expiresAt });
        await save(job); // Durable submission fence: a restart must never repeat /run.
        try {
          const accepted = await providerJson('/run', {
            method: 'POST', body: JSON.stringify({ model_name: 'tryon-max', inputs: { product_image: `data:${product.type};base64,${productBytes.toString('base64')}`, model_image: body.personImage, prompt, generation_mode: 'balanced', resolution: '1k', num_images: 1, output_format: 'png', return_base64: true } })
          });
          if (typeof accepted.id !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(accepted.id) || accepted.error) throw problem('Provider returned no prediction id.', 502);
          job.providerId = accepted.id;
          job.status = 'queued';
        } catch (error) {
          const rejected = error.providerHttpStatus >= 400 && error.providerHttpStatus < 500;
          job.status = rejected ? 'failed' : 'submission-unknown';
          job.message = rejected
            ? `FASHN rejected the request (HTTP ${error.providerHttpStatus}). Check the server key, account credits and provider limits before starting another request.`
            : 'Submission outcome could not be confirmed. No automatic retry will occur. Check FASHN history before choosing another paid request.';
        }
        await save(job);
        return publicJob(job);
      });
    },
    async get(id) {
      folder(id);
      await initialize();
      return locked(id, async () => publicJob(await refresh(await readJob(id))));
    },
    async remove(id) {
      folder(id);
      await initialize();
      return locked(id, async () => {
        const job = await readJob(id);
        const receipt = await removeFiles(job, 'deleted');
        return { ...publicJob(receipt), deleted: true, message: 'Local input and result images deleted. This does not cancel a request already accepted by FASHN or control its retention policy.' };
      });
    },
    async media(id) {
      folder(id);
      await initialize();
      return locked(id, async () => {
        let job = await readJob(id);
        if (Date.parse(job.expiresAt) <= now() && !['deleted', 'expired'].includes(job.status)) job = await removeFiles(job, 'expired');
        if (job.status !== 'completed') throw problem('Try-on image is unavailable.', 404);
        const data = await readFile(path.join(folder(id), 'result'));
        return { data, contentType: job.resultType || 'image/png' };
      });
    },
    async cleanup() {
      await initialize(true);
    }
  };
}
