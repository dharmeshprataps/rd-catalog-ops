/** Operator preparation from existing original media. No intake or publication. */
import { all, changed, fail, first, nowIso, sha256, strictObject, textField, uuid, validId } from '../server/core.mjs';
import { requireMembership } from '../server/auth.mjs';
import { sourceProductIds, sourceMetadata, sourceProductLinksExplicit, SOURCE_MEDIA_PROVENANCE } from '../server/source-links.mjs';

// Use the same projection for planning and for the write-time comparison. A
// ready file, its capture evidence or its position can change without a shop edit.
const gallery = `(SELECT json_group_array(json_array(id, kind, verified)) FROM (
  SELECT a.id, a.kind, CASE WHEN a.provenance NOT IN (${SOURCE_MEDIA_PROVENANCE}) THEN 0 WHEN
    (a.provenance='instagram_original' AND a.source_post_id=s.id)
    OR EXISTS (SELECT 1 FROM v2_job_stages att JOIN v2_jobs job ON job.id=att.job_id
      WHERE att.source_id=s.id AND job.shop_id=s.shop_id AND att.stage='asset_attestation'
        AND att.status='complete' AND json_valid(att.output_json)
        AND att.output_json->>'assetId'=a.id AND att.output_json->>'sha256'=a.sha256
        AND att.output_json->>'provenance' IN ('instagram_original','video_frame'))
    OR (a.provenance='video_frame' AND a.source_post_id=s.id AND EXISTS (
      SELECT 1 FROM v2_assets parent JOIN v2_source_assets link ON link.asset_id=parent.id
      WHERE link.source_id=s.id AND parent.shop_id=s.shop_id AND parent.id=a.parent_asset_id
        AND parent.kind='video' AND parent.validation_status='ready' AND json_valid(a.quality_json)
        AND a.quality_json->>'parentSha256'=parent.sha256
        AND a.frame_timestamp_ms BETWEEN 0 AND parent.duration_ms))
    THEN 1 ELSE 0 END AS verified
  FROM v2_source_assets sa JOIN v2_assets a ON a.id=sa.asset_id
  WHERE sa.source_id=s.id AND a.shop_id=s.shop_id AND a.validation_status='ready'
    AND a.kind IN ('photo','video')
  ORDER BY CASE a.kind WHEN 'photo' THEN 0 ELSE 1 END, sa.position, a.id LIMIT 37
))`;

async function receipt(env, data, digest) {
  const row = await first(env, 'SELECT shop_id,type,payload_json FROM v2_events WHERE id=?', data.requestId);
  if (!row) return null;
  if (row.type === 'preview_prepared' && row.shop_id === data.shopId) {
    const result = JSON.parse(row.payload_json);
    if (result.inputHash === digest) return result;
  }
  fail(409, 'This request already belongs to a different operation or selection.', 'preview_conflict');
}

async function editorShop(env, data) {
  const shop = await requireMembership(env, data.accountId, data.shopId);
  if (!['owner','editor'].includes(shop.membership_role)) {
    fail(403, 'A shop editor is required to prepare this preview.', 'preview_forbidden');
  }
  return shop;
}

async function planEntries(env, data) {
  const ids = data.entries.map(entry => entry.sourceId);
  const rows = await all(env, `SELECT s.*, ${gallery} AS gallery FROM v2_sources s
    WHERE s.shop_id=? AND s.id IN (SELECT value FROM json_each(?))`, data.shopId, JSON.stringify(ids));
  const sources = new Map(rows.map(row => [row.id, row]));
  const candidates = new Set(rows.flatMap(sourceProductIds));
  const existing = await all(env, 'SELECT id FROM v2_products WHERE shop_id=? AND id IN (SELECT value FROM json_each(?))',
    data.shopId, JSON.stringify([...candidates]));
  const productIds = new Set(existing.map(row => row.id));
  const plan = [];
  for (const entry of data.entries) {
    const source = sources.get(entry.sourceId);
    if (!source) fail(404, 'Source not found.', 'source_not_found');
    const links = sourceProductIds(source).filter(id => productIds.has(id));
    const common = { sourceId: source.id, version: source.version };
    if (links.length > 1) fail(409, 'Choose a specific product for a source with several linked products.', 'preview_conflict');
    if (links.length === 1) {
      plan.push({ ...common, productId: links[0] });
      continue;
    }
    if (sourceProductLinksExplicit(source)) fail(409, 'The seller removed this post from its product.', 'preview_conflict');
    const media = JSON.parse(source.gallery);
    const photos = media.filter(([,kind]) => kind === 'photo');
    if (!photos.length) fail(400, 'Add a usable original photo before preparing this preview.', 'image_required');
    if (photos.length > 24 || media.length - photos.length > 12) fail(400, 'Choose fewer source photos or videos.', 'source_gallery_limit');
    if (media.some(([, ,verified]) => !verified)) fail(400, 'Use verified original source media for this preview.', 'unverified_source');
    plan.push({ ...common, productId: source.id, title: entry.title.trim(), gallery: source.gallery,
      cover: photos[0][0], assets: media.map(([id]) => id), url: source.canonical_url,
      metadata: { ...sourceMetadata(source), productIds: [source.id] } });
  }
  return plan;
}

export async function bootstrapPreview(env, data) {
  strictObject(data, ['shopId','accountId','entries','requestId']);
  if (![data.shopId, data.accountId, data.requestId].every(validId) ||
      !Array.isArray(data.entries) || !data.entries.length || data.entries.length > 20) {
    fail(400, 'Choose a bounded set of existing sources.', 'invalid_preview');
  }
  if (!await first(env, 'SELECT id FROM v2_accounts WHERE id=?', data.accountId)) fail(404, 'Owner account not found.', 'owner_not_found');
  const shop = await editorShop(env, data);
  for (const entry of data.entries) {
    strictObject(entry, ['sourceId','title']);
    if (!validId(entry.sourceId)) fail(400, 'Choose an existing source.', 'invalid_source');
    textField(entry.title, 'product title', { min: 1, max: 180 });
  }
  if (new Set(data.entries.map(entry => entry.sourceId)).size !== data.entries.length) fail(400, 'Choose each source only once.', 'invalid_preview');
  // Keep the exact legacy digest so receipts written before this change replay.
  const digest = await sha256(JSON.stringify(data));
  const previous = await receipt(env, data, digest);
  if (previous) return previous;

  const plan = await planEntries(env, data);
  const additions = plan.filter(entry => entry.assets);
  const result = { prepared: true, shopId: data.shopId, productIds: plan.map(entry => entry.productId), inputHash: digest };
  const token = uuid(), stamp = nowIso();
  const gate = 'EXISTS (SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?)';
  const gateArgs = [data.shopId, token];
  const items = JSON.stringify(additions);
  // Changing only the token for already-linked entries keeps the public and
  // draft revisions intact. The receipt still shares their transaction.
  const guard = env.DB.prepare(`UPDATE v2_shops
    SET draft_version=draft_version+?, mutation_token=?, updated_at=CASE WHEN ?>0 THEN ? ELSE updated_at END
    WHERE id=? AND draft_version=?
      AND EXISTS (SELECT 1 FROM v2_memberships WHERE shop_id=? AND account_id=? AND role IN ('owner','editor'))
      AND NOT EXISTS (SELECT 1 FROM v2_events WHERE id=?)
      AND (SELECT COUNT(*) FROM v2_products WHERE shop_id=?)+?<=500
      AND NOT EXISTS (SELECT 1 FROM json_each(?) item
        LEFT JOIN v2_sources s ON s.id=item.value->>'sourceId' AND s.shop_id=?
        WHERE s.version IS NOT (item.value->>'version')
          OR CASE WHEN json_type(item.value,'$.assets') IS NULL THEN
            NOT EXISTS (SELECT 1 FROM v2_products WHERE id=item.value->>'productId' AND shop_id=s.shop_id)
          ELSE ${gallery} IS NOT (item.value->>'gallery')
            OR s.canonical_url IS NOT (item.value->>'url')
            OR EXISTS (SELECT 1 FROM v2_products WHERE id=item.value->>'productId') END)`)
    .bind(additions.length, token, additions.length, stamp, data.shopId, shop.draft_version,
      data.shopId, data.accountId, data.requestId, data.shopId, additions.length, JSON.stringify(plan), data.shopId);
  const writes = [guard];
  if (additions.length) {
    writes.push(env.DB.prepare(`INSERT INTO v2_products
      (id,shop_id,title,status,cover_asset_id,reel_urls_json,created_at,updated_at)
      SELECT value->>'productId',?,value->>'title','active',value->>'cover',json_array(value->>'url'),?,?
      FROM json_each(?) WHERE ${gate}`).bind(data.shopId, stamp, stamp, items, ...gateArgs));
    writes.push(env.DB.prepare(`INSERT INTO v2_product_media(product_id,asset_id,position)
      SELECT item.value->>'productId', asset.value, asset.key FROM json_each(?) item,
        json_each(item.value,'$.assets') asset WHERE ${gate}`).bind(items, ...gateArgs));
    writes.push(env.DB.prepare(`UPDATE v2_sources SET metadata_json=item.value->'metadata',version=version+1,updated_at=?
      FROM json_each(?) item WHERE v2_sources.id=item.value->>'sourceId' AND shop_id=? AND ${gate}`)
      .bind(stamp, items, data.shopId, ...gateArgs));
  }
  writes.push(env.DB.prepare(`INSERT INTO v2_events(id,shop_id,type,payload_json,created_at)
    SELECT ?,?,'preview_prepared',?,? WHERE ${gate}`).bind(data.requestId, data.shopId, JSON.stringify(result), stamp, ...gateArgs));
  const outcomes = await env.DB.batch(writes);
  if (changed(outcomes[0]) === 1) return result;
  await editorShop(env, data);
  const concurrent = await receipt(env, data, digest);
  if (concurrent) return concurrent;
  const count = await first(env, 'SELECT COUNT(*) AS n FROM v2_products WHERE shop_id=?', data.shopId);
  if (count.n + additions.length > 500) fail(429, 'This shop has reached its limit of five hundred products.', 'product_limit');
  fail(409, 'The catalogue or selected sources changed. Refresh and retry this preview.', 'preview_conflict');
}
