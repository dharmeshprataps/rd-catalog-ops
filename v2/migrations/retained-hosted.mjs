/** Deployment-private, operator-authenticated handover of the fixed audited pilot. */
import { Buffer } from 'node:buffer';
import { fail, first, json, nowIso, readJson, sha256, strictObject, textField, uuid, validId } from '../server/core.mjs';
import { requireMembership } from '../server/auth.mjs';
import { assetView, inspectMedia } from '../server/media.mjs';
import { importRetainedGarment } from './retained-garment.mjs';
const SHOP = '3d16ce8b-473d-4fb4-a0c0-55e53b96d5bf', OWNER = 'dced0e97-3240-4130-bdc1-1729e991d7cd';
const HASH = /^[a-f0-9]{64}$/, SHORTCODE = /^[A-Za-z0-9_-]{5,64}$/, MAX_BODY = 25 * 1024 * 1024 + 65536;
const OWNER_SQL = "EXISTS(SELECT 1 FROM v2_memberships WHERE shop_id=? AND account_id=? AND role='owner')";
const SOURCE_SQL = "EXISTS(SELECT 1 FROM v2_sources WHERE id=? AND shop_id=? AND provider='instagram' AND external_id=? AND canonical_url=? AND status='captured')";
const conflict = () => fail(409, 'The retained source or original asset conflicts with saved data. Review the handover.', 'retained_handover_conflict');
const invalid = () => fail(503, 'The approved retained handover manifest is unavailable or invalid.', 'invalid_retained_manifest');
const parse = value => { try {
    return JSON.parse(value);
}
catch {
    return null;
} };
const ownerArgs = () => [SHOP, OWNER];
async function owner(env) { const shop = await requireMembership(env, OWNER, SHOP); if (shop.membership_role !== 'owner')
    fail(403, 'The original pilot owner must still manage this shop.', 'handover_forbidden'); return shop; }
async function approvedManifest(manifest) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))
        invalid();
    strictObject(manifest, ['schemaVersion', 'shopId', 'accountId', 'sources', 'assets', 'garments', 'auditId']);
    const { auditId, ...contents } = manifest;
    if (manifest.schemaVersion !== 1 || manifest.shopId !== SHOP || manifest.accountId !== OWNER || !HASH.test(auditId || '') || await sha256(JSON.stringify(contents)) !== auditId)
        invalid();
    if (!Array.isArray(manifest.sources) || !manifest.sources.length || manifest.sources.length > 30 || !Array.isArray(manifest.assets) || !manifest.assets.length || manifest.assets.length > 128 || !Array.isArray(manifest.garments) || !manifest.garments.length || manifest.garments.length > 30)
        invalid();
    const sources = new Map(), assets = new Map(), garments = new Map(), requests = new Set(), units = new Set(), usedAssets = new Set();
    for (const source of manifest.sources) {
        strictObject(source, ['shortcode', 'url', 'caption']);
        if (!SHORTCODE.test(source.shortcode || '') || source.url !== `https://www.instagram.com/reel/${source.shortcode}/` || sources.has(source.shortcode))
            invalid();
        if (source.caption !== undefined)
            textField(source.caption, 'source caption', { max: 5000 });
        sources.set(source.shortcode, source);
    }
    for (const asset of manifest.assets) {
        strictObject(asset, ['sha256', 'shortcode', 'kind', 'mimeType', 'byteSize', 'width', 'height', 'durationMs', 'verification', 'frameCount']);
        const video = asset.kind === 'video';
        if (!HASH.test(asset.sha256 || '') || assets.has(asset.sha256) || !sources.has(asset.shortcode) || !['photo', 'video'].includes(asset.kind) || !Number.isInteger(asset.byteSize) || asset.byteSize < 24 || asset.byteSize > (video ? 25 : 8) * 1024 * 1024 || ![asset.width, asset.height].every(value => Number.isInteger(value) && value >= (video ? 64 : 15) && value <= 16384))
            invalid();
        if (video) {
            if (asset.mimeType !== 'video/mp4' || asset.verification !== 'ffprobe-frames-v1' || !Number.isInteger(asset.frameCount) || asset.frameCount < 6 || asset.frameCount > 10000000 || !Number.isInteger(asset.durationMs) || asset.durationMs < 500 || asset.durationMs > 86400000)
                invalid();
        }
        else if (!['image/jpeg', 'image/png', 'image/webp'].includes(asset.mimeType) || asset.verification !== 'instagram-rendered-media-v1' || asset.durationMs !== null || asset.frameCount !== undefined)
            invalid();
        assets.set(asset.sha256, asset);
    }
    for (const garment of manifest.garments) {
        strictObject(garment, ['sampleId', 'requestId', 'title', 'description', 'sources', 'photos', 'measurementNotes']);
        if (!/^product-[a-f0-9]{12}$/.test(garment.sampleId || '') || garments.has(garment.sampleId) || !validId(garment.requestId) || requests.has(garment.requestId) || !Array.isArray(garment.sources) || !garment.sources.length || garment.sources.length > 12 || !Array.isArray(garment.photos) || !garment.photos.length || garment.photos.length > 24)
            invalid();
        textField(garment.title, 'garment title', { min: 1, max: 180 });
        textField(garment.description ?? '', 'garment description', { max: 4000 });
        if (garment.measurementNotes !== undefined)
            textField(garment.measurementNotes, 'qualitative fit notes', { max: 1000 });
        const sourceSet = new Set(), photoSet = new Set();
        for (const source of garment.sources) {
            strictObject(source, ['shortcode', 'videoHash', 'units']);
            const asset = assets.get(source.videoHash);
            if (!sources.has(source.shortcode) || sourceSet.has(source.shortcode) || asset?.shortcode !== source.shortcode || asset.kind !== 'video' || !Array.isArray(source.units) || !source.units.length || source.units.length > 4 || new Set(source.units).size !== source.units.length)
                invalid();
            for (const unit of source.units) {
                const key = source.shortcode + ':' + unit;
                if (!Number.isInteger(unit) || unit < 1 || unit > 4 || units.has(key))
                    invalid();
                units.add(key);
            }
            sourceSet.add(source.shortcode);
            usedAssets.add(asset.sha256);
        }
        for (const photo of garment.photos) {
            strictObject(photo, ['shortcode', 'hash', 'sharedPost']);
            const asset = assets.get(photo.hash);
            if (!sourceSet.has(photo.shortcode) || asset?.shortcode !== photo.shortcode || asset.kind !== 'photo' || typeof photo.sharedPost !== 'boolean' || photoSet.has(photo.hash))
                invalid();
            photoSet.add(photo.hash);
            usedAssets.add(photo.hash);
        }
        requests.add(garment.requestId);
        garments.set(garment.sampleId, garment);
    }
    if (usedAssets.size !== assets.size)
        invalid();
    return { auditId, sources, assets, garments };
}
async function boundedUpload(request) {
    const length = request.headers.get('content-length');
    if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BODY))
        fail(413, 'Choose one bounded original asset.', 'file_too_large');
    const reader = request.body?.getReader();
    if (!reader)
        fail(400, 'Choose one original asset.', 'missing_file');
    const parts = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                break;
            size += value.byteLength;
            if (size > MAX_BODY) {
                await reader.cancel();
                fail(413, 'Choose one bounded original asset.', 'file_too_large');
            }
            parts.push(value);
        }
    }
    finally {
        reader.releaseLock();
    }
    let form;
    try {
        form = await new Response(Buffer.concat(parts, size), { headers: { 'content-type': request.headers.get('content-type') } }).formData();
    }
    catch {
        fail(400, 'The asset upload could not be read.', 'invalid_retained_handover');
    }
    const entries = [...form.entries()];
    if (entries.length !== 4 || new Set(entries.map(([key]) => key)).size !== 4 || entries.some(([key]) => !['action', 'auditId', 'sha256', 'file'].includes(key)) || form.get('action') !== 'asset' || typeof form.get('sha256') !== 'string' || typeof form.get('file') === 'string' || !form.get('file'))
        fail(400, 'Send one approved asset and its hash.', 'invalid_retained_handover');
    return { auditId: form.get('auditId'), hash: form.get('sha256'), bytes: new Uint8Array(await form.get('file').arrayBuffer()) };
}
function sourceArgs(source, id) { return [id, SHOP, source.shortcode, source.url]; }
function sameAsset(row, sourceId, asset) {
    return row && row.shop_id === SHOP && row.source_post_id === sourceId && row.sha256 === asset.sha256 && row.kind === asset.kind && row.mime_type === asset.mimeType && row.byte_size === asset.byteSize && row.width === asset.width && row.height === asset.height && row.duration_ms === asset.durationMs && row.provenance === 'instagram_original' && row.parent_asset_id === null && row.frame_timestamp_ms === null && row.object_key === `v2/${SHOP}/assets/${asset.sha256}` && ['uploading', 'ready'].includes(row.validation_status);
}
async function sourceRow(env, source) {
    let row = await first(env, "SELECT * FROM v2_sources WHERE shop_id=? AND provider='instagram' AND external_id=?", SHOP, source.shortcode);
    if (!row) {
        const stamp = nowIso();
        await env.DB.prepare(`INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,caption,status,metadata_json,version,created_at,updated_at) SELECT ?,?,'instagram',?,? ,?,'captured',?,1,?,? WHERE ${OWNER_SQL} AND (SELECT COUNT(*) FROM v2_sources WHERE shop_id=?)<100 ON CONFLICT(shop_id,provider,external_id) DO NOTHING`).bind(uuid(), SHOP, source.shortcode, source.url, source.caption || '', JSON.stringify({ sourceVerification: 'retained-original-audit-v1' }), stamp, stamp, ...ownerArgs(), SHOP).run();
        row = await first(env, "SELECT * FROM v2_sources WHERE shop_id=? AND provider='instagram' AND external_id=?", SHOP, source.shortcode);
    }
    if (!row || row.canonical_url !== source.url || row.status !== 'captured' || !parse(row.metadata_json) || typeof parse(row.metadata_json) !== 'object' || Array.isArray(parse(row.metadata_json)))
        conflict();
    return row;
}
const receiptKey = (auditId, hash) => sha256('retained-asset:' + auditId + ':' + hash);
const receiptData = (auditId, sourceId, row, asset) => ({ auditId, sourceId, assetId: row.id, sha256: asset.sha256, kind: asset.kind, byteSize: asset.byteSize, width: asset.width, height: asset.height, durationMs: asset.durationMs, verification: asset.verification, ...(asset.kind === 'video' ? { frameCount: asset.frameCount } : {}) });
async function checkReceipt(env, auditId, sourceId, row, asset) { const id = await receiptKey(auditId, asset.sha256), event = await first(env, 'SELECT * FROM v2_events WHERE id=?', id), expected = JSON.stringify(receiptData(auditId, sourceId, row, asset)); if (event && (event.shop_id !== SHOP || event.type !== 'retained_sample_asset' || event.payload_json !== expected))
    conflict(); return { id, event, expected }; }
async function objectBytes(env, row, asset, { hash = false } = {}) {
    const object = hash || !env.BUCKET.head ? await env.BUCKET.get(row.object_key) : await env.BUCKET.head(row.object_key);
    if (!object)
        return false;
    if (object.size !== undefined && object.size !== asset.byteSize)
        conflict();
    if (hash) {
        const bytes = new Uint8Array(object.arrayBuffer ? await object.arrayBuffer() : await new Response(object.body).arrayBuffer());
        if (bytes.length !== asset.byteSize || await sha256(bytes) !== asset.sha256)
            conflict();
    }
    return true;
}
async function stageAsset(request, env, approved) {
    const { auditId, hash, bytes } = await boundedUpload(request);
    if (auditId !== approved.auditId)
        conflict();
    const asset = approved.assets.get(hash);
    if (!asset)
        fail(400, 'This asset is not in the approved handover.', 'invalid_retained_handover');
    const media = inspectMedia(bytes);
    if (bytes.length !== asset.byteSize || await sha256(bytes) !== hash || media.kind !== asset.kind || media.mimeType !== asset.mimeType || media.width !== asset.width || media.height !== asset.height)
        conflict();
    await owner(env);
    const source = approved.sources.get(asset.shortcode);
    let row = await first(env, 'SELECT * FROM v2_assets WHERE shop_id=? AND sha256=?', SHOP, hash);
    const reused = !!row;
    const existingSource = await first(env, "SELECT * FROM v2_sources WHERE shop_id=? AND provider='instagram' AND external_id=?", SHOP, source.shortcode);
    if (row && !sameAsset(row, existingSource?.id, asset))
        conflict();
    const rowSource = await sourceRow(env, source);
    if (row && !sameAsset(row, rowSource.id, asset))
        conflict();
    if (!row) {
        const stamp = nowIso(), id = uuid();
        await env.DB.prepare(`INSERT INTO v2_assets(id,shop_id,object_key,sha256,kind,mime_type,byte_size,width,height,duration_ms,provenance,source_post_id,parent_asset_id,frame_timestamp_ms,validation_status,quality_json,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,'instagram_original',?,NULL,NULL,'uploading','{}',? WHERE ${OWNER_SQL} AND ${SOURCE_SQL} AND (SELECT COUNT(*) FROM v2_assets WHERE shop_id=?)<1000 AND (SELECT COALESCE(SUM(byte_size),0) FROM v2_assets WHERE shop_id=?)+?<=536870912 ON CONFLICT(shop_id,sha256) DO NOTHING`).bind(id, SHOP, `v2/${SHOP}/assets/${hash}`, hash, asset.kind, asset.mimeType, asset.byteSize, asset.width, asset.height, asset.durationMs, rowSource.id, stamp, ...ownerArgs(), ...sourceArgs(source, rowSource.id), SHOP, SHOP, asset.byteSize).run();
        row = await first(env, 'SELECT * FROM v2_assets WHERE shop_id=? AND sha256=?', SHOP, hash);
    }
    await owner(env);
    if (!sameAsset(row, rowSource.id, asset))
        conflict();
    const receipt = await checkReceipt(env, approved.auditId, rowSource.id, row, asset);
    if (!await objectBytes(env, row, asset, { hash: true })) {
        await owner(env);
        await env.BUCKET.put(row.object_key, bytes, { httpMetadata: { contentType: asset.mimeType } });
    }
    await owner(env);
    const stamp = nowIso(), condition = `${OWNER_SQL} AND ${SOURCE_SQL}`, args = [...ownerArgs(), ...sourceArgs(source, rowSource.id)], ready = "EXISTS(SELECT 1 FROM v2_assets WHERE id=? AND shop_id=? AND source_post_id=? AND sha256=? AND provenance='instagram_original' AND validation_status='ready')", readyArgs = [row.id, SHOP, rowSource.id, hash];
    const quality = { checks: media.checks, sourceVerification: 'retained-original-audit-v1', sourceUrl: source.url, verifiedSha256: hash, retainedAuditId: approved.auditId, ...(asset.kind === 'video' ? { fullDecode: true, decoder: asset.verification, frameCount: asset.frameCount } : {}) };
    await env.DB.batch([
        env.DB.prepare(`UPDATE v2_assets SET validation_status='ready',quality_json=? WHERE id=? AND shop_id=? AND source_post_id=? AND sha256=? AND validation_status='uploading' AND ${condition}`).bind(JSON.stringify(quality), ...readyArgs, ...args),
        env.DB.prepare(`UPDATE v2_shops SET draft_version=draft_version+1,mutation_token=?,updated_at=? WHERE id=? AND ${condition} AND ${ready} AND NOT EXISTS(SELECT 1 FROM v2_source_assets WHERE source_id=? AND asset_id=?)`).bind(uuid(), stamp, SHOP, ...args, ...readyArgs, rowSource.id, row.id),
        env.DB.prepare(`UPDATE v2_sources SET version=version+1,updated_at=? WHERE id=? AND shop_id=? AND ${condition} AND ${ready} AND NOT EXISTS(SELECT 1 FROM v2_source_assets WHERE source_id=? AND asset_id=?)`).bind(stamp, rowSource.id, SHOP, ...args, ...readyArgs, rowSource.id, row.id),
        env.DB.prepare(`INSERT INTO v2_source_assets(source_id,asset_id,position) SELECT ?,?,(SELECT COALESCE(MAX(position),-1)+1 FROM v2_source_assets WHERE source_id=?) WHERE ${condition} AND ${ready} ON CONFLICT(source_id,asset_id) DO NOTHING`).bind(rowSource.id, row.id, rowSource.id, ...args, ...readyArgs),
        env.DB.prepare(`INSERT INTO v2_events(id,shop_id,type,payload_json,created_at) SELECT ?,?,'retained_sample_asset',?,? WHERE ${condition} AND ${ready} AND EXISTS(SELECT 1 FROM v2_source_assets WHERE source_id=? AND asset_id=?) ON CONFLICT(id) DO NOTHING`).bind(receipt.id, SHOP, receipt.expected, stamp, ...args, ...readyArgs, rowSource.id, row.id),
    ]);
    await owner(env);
    row = await first(env, 'SELECT * FROM v2_assets WHERE id=? AND shop_id=?', row.id, SHOP);
    const saved = await checkReceipt(env, approved.auditId, rowSource.id, row, asset);
    if (!sameAsset(row, rowSource.id, asset) || row.validation_status !== 'ready' || !saved.event || !await first(env, 'SELECT source_id FROM v2_source_assets WHERE source_id=? AND asset_id=?', rowSource.id, row.id))
        conflict();
    return json({ auditId: approved.auditId, asset: assetView(row), source: { id: rowSource.id, shortcode: source.shortcode, url: source.url }, reused }, 201);
}
async function stageGarment(request, env, approved) {
    const data = strictObject(await readJson(request), ['action', 'auditId', 'sampleId']);
    if (data.auditId !== approved.auditId)
        conflict();
    if (data.action !== 'garment' || typeof data.sampleId !== 'string' || !approved.garments.has(data.sampleId))
        fail(400, 'Choose an approved retained garment.', 'invalid_retained_handover');
    await owner(env);
    const garment = approved.garments.get(data.sampleId), refs = [...garment.photos.map(photo => photo.hash), ...garment.sources.map(source => source.videoHash)];
    for (const hash of new Set(refs)) {
        const asset = approved.assets.get(hash), source = approved.sources.get(asset.shortcode), storedSource = await first(env, "SELECT * FROM v2_sources WHERE shop_id=? AND provider='instagram' AND external_id=?", SHOP, source.shortcode), row = await first(env, 'SELECT * FROM v2_assets WHERE shop_id=? AND sha256=?', SHOP, hash);
        if (!storedSource || storedSource.status !== 'captured' || storedSource.canonical_url !== source.url || !sameAsset(row, storedSource.id, asset) || row.validation_status !== 'ready' || !await first(env, 'SELECT source_id FROM v2_source_assets WHERE source_id=? AND asset_id=?', storedSource.id, row.id))
            conflict();
        const receipt = await checkReceipt(env, approved.auditId, storedSource.id, row, asset);
        if (!receipt.event || !await objectBytes(env, row, asset, { hash: true }))
            conflict();
    }
    await owner(env);
    const result = await importRetainedGarment(env, { shopId: SHOP, accountId: OWNER, ownerOnly: true }, garment);
    return json({ auditId: approved.auditId, sampleId: garment.sampleId, ...result });
}
/** Caller must run requireOperator before dispatch. The request cannot choose a shop or manifest. */
export async function handleRetainedHandover(request, env, manifest) {
    if (request.method !== 'POST')
        fail(405, 'Use POST for this handover.', 'method_not_allowed');
    if (!env.DB?.prepare || !env.BUCKET?.get || !env.BUCKET?.put)
        fail(503, 'Private handover storage is unavailable.', 'storage_unavailable');
    const approved = await approvedManifest(manifest);
    await owner(env);
    return /^multipart\/form-data\s*;/i.test(request.headers.get('content-type') || '') ? stageAsset(request, env, approved) : stageGarment(request, env, approved);
}
