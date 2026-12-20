import {assetUrl, escape, mediaTile} from './dom.mjs';

export const eligibleSourceMedia = asset => ['photo','video'].includes(asset?.kind) && asset.validationStatus === 'ready' && Boolean(assetUrl(asset));

/** Canonical source positions, with the established photos/videos fallback for older reads. */
export function orderedSourceMedia(source) {
    const byId = new Map([...(source.photos || []), ...(source.videos || [])].filter(eligibleSourceMedia).map(asset => [asset.id, asset]));
    const order = Array.isArray(source.mediaOrder) ? source.mediaOrder : [...byId.keys()], seen = new Set();
    return order.map(id => byId.get(id)).filter(asset => { if (!asset || seen.has(asset.id)) return false; seen.add(asset.id); return true; });
}

/** Native video controls stay outside selection labels so playback never changes the selection. */
export function sourceMediaPreview(asset, index) {
    return asset.kind === 'video' ? `<div class="media-visual is-video"><video src="${escape(assetUrl(asset))}" controls playsinline preload="metadata" aria-label="Saved post video, file ${index + 1}"></video></div>` : mediaTile(asset);
}
