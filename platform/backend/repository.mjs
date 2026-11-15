/** Parameterized D1 persistence. Migrations are applied by the host, never at request time. */
export class RepositoryConflict extends Error {}
const shopFields = ['id','owner_user_id','slug','name','instagram_handle','whatsapp_number','description','created_at','updated_at'];
const productFields = ['id','shop_id','title','description','price','sizes_json','fabric','work','availability','colour','category','reel_url','photo_media_id','video_media_id','status','facts_confirmed','version','created_at','updated_at'];
const mediaFields = ['id','shop_id','object_key','mime_type','byte_size','kind','created_at'];
const copy = (value) => value ? structuredClone(value) : null;
const changed = (result) => Number(result?.meta?.changes ?? 0);
function conflict(error) {
  if (/unique constraint|constraint failed/i.test(String(error?.message))) throw new RepositoryConflict();
  throw error;
}
export function createD1Repository(db) {
  if (!db?.prepare) throw new Error('Database unavailable');
  const first = (sql, values = []) => db.prepare(sql).bind(...values).first();
  const all = async (sql, values = []) => (await db.prepare(sql).bind(...values).all()).results ?? [];
  const run = (sql, values = []) => db.prepare(sql).bind(...values).run();
  return {
    getShopByOwner: (owner) => first('SELECT * FROM shops WHERE owner_user_id = ?', [owner]),
    getShopBySlug: (slug) => first('SELECT * FROM shops WHERE slug = ?', [slug]),
    getShopById: (id) => first('SELECT * FROM shops WHERE id = ?', [id]),
    async createShop(shop) {
      try { await run(`INSERT INTO shops (${shopFields.join(',')}) VALUES (${shopFields.map(() => '?').join(',')})`, shopFields.map((key) => shop[key])); }
      catch (error) { conflict(error); }
      return shop;
    },
    async updateShop(shop) {
      const fields = shopFields.filter((key) => !['id','owner_user_id','created_at'].includes(key));
      try { await run(`UPDATE shops SET ${fields.map((key) => `${key} = ?`).join(',')} WHERE id = ? AND owner_user_id = ?`, [...fields.map((key) => shop[key]),shop.id,shop.owner_user_id]); }
      catch (error) { conflict(error); }
      return shop;
    },
    listProducts: (shopId, publishedOnly = false) => all(`SELECT * FROM products WHERE shop_id = ?${publishedOnly ? " AND status = 'published'" : ''} ORDER BY created_at DESC, id`, [shopId]),
    getProduct: (id, shopId) => first('SELECT * FROM products WHERE id = ? AND shop_id = ?', [id,shopId]),
    async createProduct(product) {
      const result = await run(`INSERT INTO products (${productFields.join(',')}) SELECT ${productFields.map(() => '?').join(',')} WHERE (SELECT COUNT(*) FROM products WHERE shop_id = ?) < 500`, [...productFields.map((key) => product[key]),product.shop_id]);
      return changed(result) ? product : null;
    },
    async updateProduct(product, expectedVersion) {
      const fields = productFields.filter((key) => !['id','shop_id','created_at'].includes(key));
      const result = await run(`UPDATE products SET ${fields.map((key) => `${key} = ?`).join(',')} WHERE id = ? AND shop_id = ? AND version = ?`, [...fields.map((key) => product[key]),product.id,product.shop_id,expectedVersion]);
      return changed(result) ? product : null;
    },
    getMedia: (id) => first('SELECT * FROM media WHERE id = ?', [id]),
    async isMediaPublished(id) {
      return Boolean(await first("SELECT id FROM products WHERE status = 'published' AND (photo_media_id = ? OR video_media_id = ?) LIMIT 1", [id,id]));
    },
    async reserveUpload(media, windowStart) {
      // D1 batches are transactional; the conditional insert and rate increment cannot race.
      const insert = db.prepare(`INSERT INTO media (${mediaFields.join(',')}) SELECT ${mediaFields.map(() => '?').join(',')} WHERE (SELECT COUNT(*) FROM media WHERE shop_id = ?) < 100 AND (SELECT COALESCE(SUM(byte_size),0) FROM media WHERE shop_id = ?) + ? <= 262144000 AND COALESCE((SELECT count FROM upload_rate_limits WHERE shop_id = ? AND window_start = ?),0) < 20`).bind(...mediaFields.map((key) => media[key]),media.shop_id,media.shop_id,media.byte_size,media.shop_id,windowStart);
      const rate = db.prepare('INSERT INTO upload_rate_limits (shop_id,window_start,count) SELECT ?,?,1 WHERE EXISTS (SELECT id FROM media WHERE id = ?) ON CONFLICT(shop_id,window_start) DO UPDATE SET count = count + 1').bind(media.shop_id,windowStart,media.id);
      const result = await db.batch([insert,rate]);
      return changed(result[0]) ? media : null;
    },
    deleteMedia: (id) => run('DELETE FROM media WHERE id = ?', [id]),
  };
}

/** Injectable test repository with the same ownership and optimistic-update behavior. */
export function createMemoryRepository(seed = {}) {
  const shops = new Map((seed.shops ?? []).map((item) => [item.id,copy(item)]));
  const products = new Map((seed.products ?? []).map((item) => [item.id,copy(item)]));
  const media = new Map((seed.media ?? []).map((item) => [item.id,copy(item)]));
  const rates = new Map();
  return {
    async getShopByOwner(owner) { return copy([...shops.values()].find((item) => item.owner_user_id === owner)); },
    async getShopBySlug(slug) { return copy([...shops.values()].find((item) => item.slug === slug)); },
    async getShopById(id) { return copy(shops.get(id)); },
    async createShop(shop) {
      if ([...shops.values()].some((item) => item.owner_user_id === shop.owner_user_id || item.slug === shop.slug)) throw new RepositoryConflict();
      shops.set(shop.id,copy(shop)); return copy(shop);
    },
    async updateShop(shop) {
      if ([...shops.values()].some((item) => item.id !== shop.id && item.slug === shop.slug)) throw new RepositoryConflict();
      shops.set(shop.id,copy(shop)); return copy(shop);
    },
    async listProducts(shopId, publishedOnly = false) { return [...products.values()].filter((item) => item.shop_id === shopId && (!publishedOnly || item.status === 'published')).sort((a,b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id)).map(copy); },
    async getProduct(id, shopId) { const item = products.get(id); return item?.shop_id === shopId ? copy(item) : null; },
    async createProduct(product) { if ([...products.values()].filter((item) => item.shop_id === product.shop_id).length >= 500) return null; products.set(product.id,copy(product)); return copy(product); },
    async updateProduct(product, expectedVersion) { const item = products.get(product.id); if (item?.shop_id !== product.shop_id || item.version !== expectedVersion) return null; products.set(product.id,copy(product)); return copy(product); },
    async getMedia(id) { return copy(media.get(id)); },
    async isMediaPublished(id) { return [...products.values()].some((item) => item.status === 'published' && (item.photo_media_id === id || item.video_media_id === id)); },
    async reserveUpload(item, windowStart) {
      const items = [...media.values()].filter((entry) => entry.shop_id === item.shop_id);
      const key = `${item.shop_id}:${windowStart}`;
      if (items.length >= 100 || items.reduce((sum,entry) => sum + entry.byte_size,0) + item.byte_size > 262144000 || (rates.get(key) ?? 0) >= 20) return null;
      media.set(item.id,copy(item)); rates.set(key,(rates.get(key) ?? 0) + 1); return copy(item);
    },
    async deleteMedia(id) { media.delete(id); },
  };
}
