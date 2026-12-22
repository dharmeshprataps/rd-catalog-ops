/** Parameterized D1 persistence. Migrations are applied by the host, never at request time. */
import { storedProductGallery } from './product-gallery.mjs';
export class RepositoryConflict extends Error {}
const shopFields = ['id','owner_user_id','slug','name','instagram_handle','whatsapp_number','description','created_at','updated_at'];
const productFields = ['id','shop_id','title','description','listing_type','security_deposit','price','sizes_json','fabric','work','availability','colour','category','reel_url','photo_media_id','video_media_id','photo_media_ids_json','reels_json','status','facts_confirmed','version','created_at','updated_at'];
const mediaFields = ['id','shop_id','object_key','mime_type','byte_size','kind','created_at'];
const sourceFields = ['id','shop_id','source_kind','source_key','source_url','product_id','request_id','payload_hash','created_at'];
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
    listIntakes: (shopId) => all('SELECT * FROM catalog_sources WHERE shop_id = ? ORDER BY created_at DESC, id', [shopId]),
    async commitDraftIntake({source,product,request}) {
      if(source.shop_id!==product.shop_id||source.product_id!==product.id||request.shop_id!==source.shop_id||request.source_id!==source.id||request.request_id!==source.request_id||request.payload_hash!==source.payload_hash)throw new Error('Invalid intake commit.');
      // All three conditional writes share one transaction. A racing canonical
      // source/request replay cannot leave an unlinked product behind.
      const insertProduct=db.prepare(`INSERT INTO products (${productFields.join(',')}) SELECT ${productFields.map(()=>'?').join(',')} WHERE (SELECT COUNT(*) FROM products WHERE shop_id = ?) < 500 AND (SELECT COUNT(*) FROM catalog_intake_requests WHERE shop_id = ?) < 5000 AND NOT EXISTS(SELECT 1 FROM catalog_sources WHERE shop_id = ? AND source_kind = ? AND source_key = ?) AND NOT EXISTS(SELECT 1 FROM catalog_sources WHERE shop_id = ? AND request_id = ?) AND NOT EXISTS(SELECT 1 FROM catalog_intake_requests WHERE shop_id = ? AND request_id = ?)`).bind(...productFields.map(key=>product[key]),source.shop_id,source.shop_id,source.shop_id,source.source_kind,source.source_key,source.shop_id,request.request_id,source.shop_id,request.request_id);
      const insertSource=db.prepare(`INSERT INTO catalog_sources (${sourceFields.join(',')}) SELECT ${sourceFields.map(()=>'?').join(',')} WHERE EXISTS(SELECT 1 FROM products WHERE id = ? AND shop_id = ?)`).bind(...sourceFields.map(key=>source[key]),product.id,source.shop_id);
      const insertRequest=db.prepare('INSERT INTO catalog_intake_requests (shop_id,request_id,payload_hash,source_id,created_at) SELECT ?,?,?,id,? FROM catalog_sources WHERE shop_id = ? AND source_kind = ? AND source_key = ? AND (SELECT COUNT(*) FROM catalog_intake_requests WHERE shop_id = ?) < 5000 ON CONFLICT(shop_id,request_id) DO NOTHING').bind(source.shop_id,request.request_id,request.payload_hash,request.created_at,source.shop_id,source.source_kind,source.source_key,source.shop_id);
      await db.batch([insertProduct,insertSource,insertRequest]);
      const savedRequest=await first('SELECT * FROM catalog_intake_requests WHERE shop_id = ? AND request_id = ?', [source.shop_id,request.request_id]);
      if(!savedRequest){
        const count=await first('SELECT COUNT(*) AS count FROM catalog_intake_requests WHERE shop_id = ?', [source.shop_id]);
        return {kind:Number(count?.count)>=5000?'receipt-limit':'product-limit'};
      }
      if(savedRequest.payload_hash!==request.payload_hash)return {kind:'request-conflict'};
      const savedSource=await first('SELECT * FROM catalog_sources WHERE id = ? AND shop_id = ?', [savedRequest.source_id,source.shop_id]);
      if(!savedSource)throw new Error('Intake source unavailable.');
      const savedProduct=await first('SELECT * FROM products WHERE id = ? AND shop_id = ?', [savedSource.product_id,source.shop_id]);
      if(!savedProduct)throw new Error('Intake product unavailable.');
      return {kind:savedSource.id===source.id?'created':'replayed',source:savedSource,product:savedProduct};
    },
    getMedia: (id) => first('SELECT * FROM media WHERE id = ?', [id]),
    listMedia: (shopId) => all('SELECT * FROM media WHERE shop_id = ?', [shopId]),
    getMediaMany: (ids) => {const unique=[...new Set(ids)];if(!unique.length)return Promise.resolve([]);if(unique.length>36)throw new Error('Gallery media limit exceeded');return all(`SELECT * FROM media WHERE id IN (${unique.map(()=>'?').join(',')})`,unique);},
    async isMediaPublished(id) {
      return Boolean(await first("SELECT m.id FROM media m JOIN products p ON p.shop_id=m.shop_id WHERE m.id=? AND p.status='published' AND (p.photo_media_id=m.id OR p.video_media_id=m.id OR EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(p.photo_media_ids_json) THEN p.photo_media_ids_json ELSE '[]' END) photo WHERE photo.type='text' AND photo.value=m.id) OR EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(p.reels_json) THEN p.reels_json ELSE '[]' END) reel WHERE CASE WHEN reel.type='object' THEN json_extract(reel.value,'$.mediaId') ELSE NULL END=m.id)) LIMIT 1", [id]));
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
  const sources = new Map((seed.sources ?? seed.catalogSources ?? []).map((item)=>[item.id,copy(item)]));
  const intakeRequests = new Map((seed.intakeRequests ?? []).map((item)=>[`${item.shop_id}:${item.request_id}`,copy(item)]));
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
    async listIntakes(shopId) { return [...sources.values()].filter(item=>item.shop_id===shopId).sort((a,b)=>b.created_at.localeCompare(a.created_at)||a.id.localeCompare(b.id)).map(copy); },
    async commitDraftIntake({source,product,request}) {
      if(source.shop_id!==product.shop_id||source.product_id!==product.id||request.shop_id!==source.shop_id||request.source_id!==source.id||request.request_id!==source.request_id||request.payload_hash!==source.payload_hash||!shops.has(source.shop_id))throw new Error('Invalid intake commit.');
      const key=`${request.shop_id}:${request.request_id}`,existingRequest=intakeRequests.get(key);
      if(existingRequest){
        if(existingRequest.payload_hash!==request.payload_hash)return {kind:'request-conflict'};
        const savedSource=sources.get(existingRequest.source_id),savedProduct=products.get(savedSource?.product_id);
        if(!savedSource||!savedProduct||savedSource.shop_id!==source.shop_id||savedProduct.shop_id!==source.shop_id)throw new Error('Intake product unavailable.');
        return {kind:'replayed',source:copy(savedSource),product:copy(savedProduct)};
      }
      if([...intakeRequests.values()].filter(item=>item.shop_id===source.shop_id).length>=5000)return {kind:'receipt-limit'};
      const existingSource=[...sources.values()].find(item=>item.shop_id===source.shop_id&&item.source_kind===source.source_kind&&item.source_key===source.source_key);
      if(existingSource){
        const savedProduct=products.get(existingSource.product_id);if(!savedProduct||savedProduct.shop_id!==source.shop_id)throw new Error('Intake product unavailable.');
        intakeRequests.set(key,copy({...request,source_id:existingSource.id}));return {kind:'replayed',source:copy(existingSource),product:copy(savedProduct)};
      }
      if([...sources.values()].some(item=>item.shop_id===source.shop_id&&item.request_id===request.request_id))throw new Error('Intake receipt unavailable.');
      if([...products.values()].filter(item=>item.shop_id===source.shop_id).length>=500)return {kind:'product-limit'};
      // No await occurs between these writes: the memory adapter has the same atomic boundary.
      products.set(product.id,copy(product));sources.set(source.id,copy(source));intakeRequests.set(key,copy(request));
      return {kind:'created',source:copy(source),product:copy(product)};
    },
    async getMedia(id) { return copy(media.get(id)); },
    async listMedia(shopId) { return [...media.values()].filter(item=>item.shop_id===shopId).map(copy); },
    async getMediaMany(ids) { return [...new Set(ids)].map(id=>copy(media.get(id))).filter(Boolean); },
    async isMediaPublished(id) { const file=media.get(id);return !!file&&[...products.values()].some((item) => {if(item.status!=='published'||item.shop_id!==file.shop_id)return false;const gallery=storedProductGallery(item);return gallery.photoMediaIds.includes(id)||gallery.reels.some(entry=>entry.mediaId===id);}); },
    async reserveUpload(item, windowStart) {
      const items = [...media.values()].filter((entry) => entry.shop_id === item.shop_id);
      const key = `${item.shop_id}:${windowStart}`;
      if (items.length >= 100 || items.reduce((sum,entry) => sum + entry.byte_size,0) + item.byte_size > 262144000 || (rates.get(key) ?? 0) >= 20) return null;
      media.set(item.id,copy(item)); rates.set(key,(rates.get(key) ?? 0) + 1); return copy(item);
    },
    async deleteMedia(id) { media.delete(id); },
  };
}
