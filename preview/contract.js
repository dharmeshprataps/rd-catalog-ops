// This contract accepts data for the fixed storefront. It never interprets
// server-supplied markup, styles, component names or navigation instructions.
export const STOREFRONT_SCHEMA_VERSION = 1;
export const STOREFRONT_LIMITS = Object.freeze({ responseBytes: 8 * 1024 * 1024, products: 500, photosPerProduct: 24, reelsPerProduct: 12, mediaReferences: 18000 });
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const MEDIA = new RegExp(`^/api/platform/media/${UUID}$`, 'i');
const PREVIEW_TOKEN = /^[a-f0-9]{64}$/;
const PRODUCT_KEYS = ['id', 'title', 'description', 'price', 'sizes', 'fabric', 'work', 'availability', 'design', 'photos', 'reels'];
const DESIGN_KEYS = ['category', 'colour', 'silhouette', 'neckline', 'sleeves', 'embroidery', 'motifPlacement', 'hem', 'dupattas', 'uncertainties'];
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export class StorefrontContractError extends Error {
  constructor(field) {
    super(`Unsupported storefront data: ${field}`);
    this.name = 'StorefrontContractError';
  }
}

function check(condition, field) {
  if (!condition) throw new StorefrontContractError(field);
}

function record(value, field) {
  check(value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)), field);
}

function keys(value, required, optional, field) {
  record(value, field);
  const allowed = new Set([...required, ...optional]);
  check(required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => allowed.has(key)), field);
}

function string(value, max, field, { nonempty = false } = {}) {
  check(typeof value === 'string' && value.length <= max && !CONTROL.test(value) && (!nonempty || value.trim().length > 0), field);
}

function list(value, max, field) {
  check(Array.isArray(value) && value.length <= max, field);
}

function filename(value, kind, field) {
  string(value, 240, field, { nonempty: true });
  check(!/[\\/]/.test(value) && value !== '.' && value !== '..' && (kind === 'photo' ? /\.(?:jpe?g|png|webp)$/i : /\.mp4$/i).test(value), field);
}

function instagram(value, field) {
  string(value, 300, field);
  if (!value) return;
  let url;
  try { url = new URL(value); } catch { throw new StorefrontContractError(field); }
  check(url.protocol === 'https:' && ['instagram.com', 'www.instagram.com'].includes(url.hostname) && !url.username && !url.password && !url.port && !url.search && !url.hash && /^\/(?:reel|p|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname), field);
}

export function validateStorefront(data, { mode, slug = '', previewToken = '' } = {}) {
  check(mode === 'shop' || mode === 'demo' || mode === 'preview', 'expected mode');
  if (mode === 'preview') check(PREVIEW_TOKEN.test(previewToken), 'preview token');
  const previewMedia = mode === 'preview' ? new RegExp(`^/api/storefront/v1/previews/${previewToken}/media/${UUID}$`) : null;
  const hasUrlMedia = mode === 'shop' || mode === 'preview';
  const allowedMedia = mode === 'preview' ? previewMedia : MEDIA;
  keys(data, ['schemaVersion', 'mode', 'shop', 'products', 'capabilities'], [], 'root fields');
  check(data.schemaVersion === STOREFRONT_SCHEMA_VERSION, 'schemaVersion');
  check(data.mode === mode, 'mode');
  keys(data.shop, ['slug', 'name', 'instagramHandle', 'description', 'whatsappNumber'], [], 'shop fields');
  string(data.shop.slug, 80, 'shop.slug');
  if (mode === 'shop') check(/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug) && data.shop.slug === slug, 'shop.slug');
  if (mode === 'preview') check(/^[a-z0-9][a-z0-9-]{0,79}$/.test(data.shop.slug), 'preview shop.slug');
  string(data.shop.name, 200, 'shop.name');
  string(data.shop.instagramHandle, 100, 'shop.instagramHandle');
  string(data.shop.description, 4000, 'shop.description');
  string(data.shop.whatsappNumber, 16, 'shop.whatsappNumber');
  check(!data.shop.whatsappNumber || /^\+?[1-9][0-9]{7,14}$/.test(data.shop.whatsappNumber), 'shop.whatsappNumber');
  check(mode !== 'preview' || data.shop.whatsappNumber === '', 'preview contact');
  keys(data.capabilities, ['tryOn'], [], 'capabilities fields');
  const tryOn = data.capabilities.tryOn;
  keys(tryOn, ['available', 'reason', 'requiresSignIn', 'maxPhotoBytes'], [], 'tryOn fields');
  check(typeof tryOn.available === 'boolean' && typeof tryOn.requiresSignIn === 'boolean', 'tryOn flags');
  string(tryOn.reason, 1000, 'tryOn.reason');
  check(Number.isSafeInteger(tryOn.maxPhotoBytes) && tryOn.maxPhotoBytes > 0 && tryOn.maxPhotoBytes <= 8 * 1024 * 1024, 'tryOn.maxPhotoBytes');
  check(mode === 'shop' || tryOn.available === false, 'read-only tryOn');
  list(data.products, STOREFRONT_LIMITS.products, 'products');
  const ids = new Set();
  let references = 0;
  data.products.forEach((product, index) => {
    const field = `products[${index}]`;
    keys(product, PRODUCT_KEYS, mode === 'demo' ? ['exampleMeasurementsInches'] : mode === 'shop' ? ['listingType','securityDeposit'] : [], `${field} fields`);
    if (Object.hasOwn(product, 'exampleMeasurementsInches')) {
      const values = product.exampleMeasurementsInches;
      keys(values, ['bust','waist','hips','blouseLength','skirtLength','dupattaLength'], [], `${field} sample measurements`);
      check(Object.values(values).every(n => Number.isFinite(n) && n > 0 && n <= 200), `${field} sample inches`);
    }
    string(product.id, 160, `${field}.id`, { nonempty: true });
    check(!ids.has(product.id), `${field}.id`);
    ids.add(product.id);
    string(product.title, 200, `${field}.title`);
    ['description', 'price', 'sizes', 'fabric', 'work', 'availability'].forEach(key => string(product[key], 4000, `${field}.${key}`));
    if (mode === 'preview') ['price', 'sizes', 'fabric', 'work', 'availability'].forEach(key => check(product[key] === '', `${field}.${key} unconfirmed`));
    keys(product.design, DESIGN_KEYS, [], `${field}.design fields`);
    DESIGN_KEYS.filter(key => key !== 'uncertainties').forEach(key => string(product.design[key], 2000, `${field}.design.${key}`));
    list(product.design.uncertainties, 30, `${field}.design.uncertainties`);
    product.design.uncertainties.forEach(value => string(value, 1000, `${field}.design.uncertainties`));
    list(product.photos, STOREFRONT_LIMITS.photosPerProduct, `${field}.photos`);
    product.photos.forEach(photo => {
      keys(photo, [hasUrlMedia ? 'url' : 'filename'], [], `${field}.photo fields`);
      if (hasUrlMedia) check(typeof photo.url === 'string' && allowedMedia.test(photo.url), `${field}.photo.url`);
      else filename(photo.filename, 'photo', `${field}.photo.filename`);
    });
    list(product.reels, STOREFRONT_LIMITS.reelsPerProduct, `${field}.reels`);
    product.reels.forEach(reel => {
      const mediaKey = hasUrlMedia ? 'mediaUrl' : 'filename';
      keys(reel, ['mixedProducts'], ['url', mediaKey], `${field}.reel fields`);
      check(typeof reel.mixedProducts === 'boolean', `${field}.reel.mixedProducts`);
      if (Object.hasOwn(reel, 'url')) instagram(reel.url, `${field}.reel.url`);
      if (Object.hasOwn(reel, mediaKey)) {
        if (hasUrlMedia) check(typeof reel.mediaUrl === 'string' && allowedMedia.test(reel.mediaUrl), `${field}.reel.mediaUrl`);
        else filename(reel.filename, 'reel', `${field}.reel.filename`);
      }
      check(Boolean(reel.url || reel[mediaKey]), `${field}.reel source`);
    });
    references += product.photos.length + product.reels.length;
    check(references <= STOREFRONT_LIMITS.mediaReferences, 'media references');
  });
  return data;
}

export async function readStorefrontResponse(response, expected) {
  check(response.ok, 'response status');
  check(/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || ''), 'response type');
  const declared = Number(response.headers.get('content-length'));
  check(!declared || declared <= STOREFRONT_LIMITS.responseBytes, 'response size');
  const reader = response.body?.getReader();
  check(Boolean(reader), 'response body');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > STOREFRONT_LIMITS.responseBytes) {
        await reader.cancel();
        throw new StorefrontContractError('response size');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new StorefrontContractError('JSON'); }
  return validateStorefront(data, expected);
}
