/** Shared product representation for seller responses and publication snapshots. */
import {all,fail} from './core.mjs';
import {assetView} from './media.mjs';
import {measurementsView} from './measurements.mjs';
import {galleryMediaView} from './photo-descriptions.mjs';

function storedList(value) {
  try {
    const result = JSON.parse(value);
    return Array.isArray(result) ? result : [];
  } catch {
    return [];
  }
}

export function productView(row, assets = [], {published = false} = {}) {
  const media = assets.filter(asset => asset.product_id === row.id && (!published || asset.validation_status === 'ready'))
    .map(asset => galleryMediaView({...assetView(asset), position: asset.position, altText: asset.alt_text}));
  return {
    id: row.id, title: row.title, description: row.description,
    priceMinor: row.price_on_request ? null : row.price_minor, currency: row.currency,
    priceOnRequest: Boolean(row.price_on_request), sizes: storedList(row.sizes_json),
    colour: row.colour, fabric: row.fabric, work: row.work, availability: row.availability,
    status: row.status, sortOrder: row.sort_order, version: row.version,
    coverAssetId: row.cover_asset_id, reelUrls: storedList(row.reel_urls_json),
    measurements: measurementsView(row.measurements_json), media,
    createdAt: row.created_at, updatedAt: row.updated_at
  };
}

async function selectProducts(env, shopId, productId, published) {
  const where = ['p.shop_id=?'];
  const values = [shopId];
  if (productId !== null) {
    where.push('p.id=?');
    values.push(productId);
  }
  if (published) where.push("p.status='active'");
  const scope = where.join(' AND ');
  const [rows, assets] = await Promise.all([
    all(env, `SELECT p.*,m.data_json AS measurements_json FROM v2_products p
      LEFT JOIN v2_product_measurements m ON m.product_id=p.id WHERE ${scope}
      ORDER BY p.sort_order,p.created_at,p.id LIMIT 501`, ...values),
    all(env, `SELECT a.*,m.product_id,m.position,m.alt_text FROM v2_products p
      JOIN v2_product_media m ON m.product_id=p.id
      JOIN v2_assets a ON a.id=m.asset_id AND a.shop_id=p.shop_id
      WHERE ${scope}${published ? " AND a.validation_status='ready'" : ''}
      ORDER BY m.position,a.id`, ...values)
  ]);
  if (rows.length > 500) fail(429,'This shop has reached its 500-product allowance.','product_limit');

  const galleries = new Map();
  for (const asset of assets) {
    if (!galleries.has(asset.product_id)) galleries.set(asset.product_id, []);
    galleries.get(asset.product_id).push(asset);
  }
  return rows.map(row => productView(row, galleries.get(row.id), {published}));
}

export function readProducts(env, shopId, {published = false} = {}) {
  return selectProducts(env, shopId, null, published);
}

export async function readProduct(env, shopId, productId) {
  if (typeof productId !== 'string' || !productId) return null;
  const products = await selectProducts(env, shopId, productId, false);
  return products[0] ?? null;
}
