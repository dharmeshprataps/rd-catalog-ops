// Internal handover of a single audited garment after its original assets have been staged.
import {changed, fail, first, nowIso, sha256, textField, uuid, validId} from '../server/core.mjs';
import {measurementData} from '../server/measurements.mjs';
import {requireMembership} from '../server/auth.mjs';

const receiptType = 'retained_sample_garment';
const shopFence = 'EXISTS (SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?)';
const conflict = () => fail(409, 'The saved garment or its original media changed. Review this handover.', 'handover_conflict');

export async function importRetainedGarment(env, {shopId, accountId, ownerOnly=false}, garment) {
  const shop = await requireMembership(env, accountId, shopId);
  const permittedRoles = ownerOnly ? ['owner'] : ['owner', 'editor'];
  if (!permittedRoles.includes(shop.membership_role)) fail(403, 'A shop editor is required.', 'handover_forbidden');
  const {sampleId, requestId, photos, sources} = garment;
  if (!/^product-[a-f0-9]{12}$/.test(sampleId) || !validId(requestId) ||
      !Array.isArray(sources) || !sources.length || sources.length > 12 ||
      !Array.isArray(photos) || !photos.length || photos.length > 24) conflict();
  const title = textField(garment.title, 'garment title', {min:1, max:180});
  const description = textField(garment.description ?? '', 'description', {max:4000});
  const measurements = measurementData({notes:garment.measurementNotes ?? ''});
  const sourceByKey = new Map();
  for (const source of sources) {
    if (!/^[A-Za-z0-9_-]{5,64}$/.test(source.shortcode) || sourceByKey.has(source.shortcode) ||
        !/^[a-f0-9]{64}$/.test(source.videoHash) || !Array.isArray(source.units) || !source.units.length ||
        source.units.length > 4 || new Set(source.units).size !== source.units.length ||
        source.units.some(unit => !Number.isInteger(unit) || unit < 1 || unit > 4)) conflict();
    sourceByKey.set(source.shortcode, source);
  }
  if (photos.some(photo => !sourceByKey.has(photo.shortcode) || typeof photo.sharedPost !== 'boolean' ||
      !/^[a-f0-9]{64}$/.test(photo.hash)) || new Set(photos.map(photo => photo.hash)).size !== photos.length) conflict();

  const digest = await sha256(JSON.stringify([shopId, sampleId, title, description,
    sources.map(s => [s.shortcode, s.units, s.videoHash]), photos.map(p => [p.shortcode, p.hash, p.sharedPost]),
    ...(measurements.notes ? [measurements.notes] : [])]));
  async function priorReceipt() {
    const event = await first(env, 'SELECT type, shop_id, payload_json FROM v2_events WHERE id=?', requestId);
    if (!event) return null;
    if (event.shop_id !== shopId || event.type !== receiptType) conflict();
    const receipt = JSON.parse(event.payload_json);
    if (receipt.digest !== digest) conflict();
    return {productId:receipt.productId, reused:true};
  }
  const prior = await priorReceipt();
  if (prior) return prior;
  const links = [], media = [], reelUrls = [];
  let cover = null;
  const expectedFiles = [...photos.map(photo => ({...photo, kind:'photo'})),
    ...sources.map(source => ({shortcode:source.shortcode, hash:source.videoHash, kind:'video'}))];
  for (const source of sources) {
    const row = await first(env, "SELECT id, version, canonical_url FROM v2_sources WHERE shop_id=? AND provider='instagram' AND external_id=? AND status='captured'", shopId, source.shortcode);
    if (!row || row.canonical_url !== 'https://www.instagram.com/reel/' + source.shortcode + '/') conflict();
    links.push(row);
    reelUrls.push(row.canonical_url);
    sourceByKey.set(source.shortcode, row);
  }
  for (const file of expectedFiles) {
    const sourceId = sourceByKey.get(file.shortcode).id;
    const asset = await first(env, `SELECT a.id FROM v2_assets a JOIN v2_source_assets sa ON sa.asset_id=a.id
      WHERE sa.source_id=? AND a.source_post_id=sa.source_id AND a.shop_id=? AND a.kind=? AND a.sha256=?
      AND a.provenance='instagram_original' AND a.validation_status='ready'`, sourceId, shopId, file.kind, file.hash);
    if (!asset) conflict();
    media.push({id:asset.id, sourceId});
    if (!cover && file.kind === 'photo' && !file.sharedPost) cover = asset.id;
  }
  const productId = uuid(), token = uuid(), stamp = nowIso();
  const args = [shopId, token];
  const unitIds = sources.flatMap(source => source.units.map(unit => source.shortcode + ':' + unit));
  const receipt = {sampleId, productId, digest, unitIds};
  // Validate source versions, original attachments and membership in the same transaction as the receipt.
  const claim = env.DB.prepare(`UPDATE v2_shops SET draft_version=draft_version+1,mutation_token=?,updated_at=?
    WHERE id=? AND draft_version=? AND EXISTS(SELECT 1 FROM v2_memberships WHERE shop_id=? AND account_id=? AND role IN (SELECT value FROM json_each(?)))
    AND (SELECT COUNT(*) FROM v2_products WHERE shop_id=?)<500
    AND NOT EXISTS(SELECT 1 FROM v2_events WHERE id=? OR (shop_id=? AND type=? AND json_extract(payload_json,'$.sampleId')=?))
    AND NOT EXISTS(SELECT 1 FROM v2_events e JOIN json_each(e.payload_json,'$.unitIds') u
      WHERE e.shop_id=? AND e.type=? AND u.value IN (SELECT value FROM json_each(?)))
    AND NOT EXISTS(SELECT 1 FROM json_each(?) k WHERE NOT EXISTS(SELECT 1 FROM v2_sources s
      WHERE s.id=json_extract(k.value,'$.id') AND s.shop_id=? AND s.version=json_extract(k.value,'$.version') AND s.status='captured'
      AND json_valid(s.metadata_json) AND json_type(s.metadata_json)='object'
      AND COALESCE(json_type(s.metadata_json,'$.productIds'),'array')='array' AND COALESCE(json_array_length(s.metadata_json,'$.productIds'),0)<20))
    AND NOT EXISTS(SELECT 1 FROM json_each(?) k WHERE NOT EXISTS(SELECT 1 FROM v2_assets a
      JOIN v2_source_assets sa ON sa.asset_id=a.id AND sa.source_id=a.source_post_id WHERE a.id=json_extract(k.value,'$.id')
      AND sa.source_id=json_extract(k.value,'$.sourceId') AND a.shop_id=? AND a.validation_status='ready' AND a.provenance='instagram_original'))`)
    .bind(token, stamp, shopId, shop.draft_version, shopId, accountId, JSON.stringify(permittedRoles), shopId, requestId, shopId, receiptType,
      sampleId, shopId, receiptType, JSON.stringify(unitIds), JSON.stringify(links), shopId, JSON.stringify(media), shopId);
  const statements = [claim, env.DB.prepare(`INSERT INTO v2_products(id,shop_id,title,description,status,cover_asset_id,reel_urls_json,created_at,updated_at)
    SELECT ?,?,?,?,'draft',?,?,?,? WHERE ${shopFence}`).bind(productId, shopId, title, description, cover, JSON.stringify(reelUrls), stamp, stamp, ...args)];
  if (measurements.notes) {
    statements.push(env.DB.prepare(`INSERT INTO v2_product_measurements(product_id,data_json,updated_at) SELECT ?,?,? WHERE ${shopFence}`)
      .bind(productId, JSON.stringify(measurements), stamp, ...args));
  }
  for (const [index, asset] of media.entries()) {
    statements.push(env.DB.prepare(`INSERT INTO v2_product_media(product_id,asset_id,position) SELECT ?,?,? WHERE ${shopFence}`).bind(productId, asset.id, index, ...args));
  }
  for (const source of links) {
    statements.push(env.DB.prepare(`UPDATE v2_sources SET version=version+1,updated_at=?,
      metadata_json=json_insert(json_insert(metadata_json,'$.productIds',json('[]')),'$.productIds[#]',?)
      WHERE id=? AND shop_id=? AND ${shopFence}`).bind(stamp, productId, source.id, shopId, ...args));
  }
  statements.push(env.DB.prepare(`INSERT INTO v2_events(id,shop_id,type,payload_json,created_at)
    SELECT ?,?,?,?,? WHERE ${shopFence}`).bind(requestId, shopId, receiptType, JSON.stringify(receipt), stamp, ...args));
  const result = await env.DB.batch(statements);
  if (changed(result[0]) !== 1) return await priorReceipt() || conflict();
  return {productId, reused:false};
}
