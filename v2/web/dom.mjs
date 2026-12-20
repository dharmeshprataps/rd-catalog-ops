export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
export function safeUrl(value, { sameOrigin = false } = {}) { if (typeof value !== 'string' || !value.trim())
    return ''; try {
    const u = new URL(value, location.origin);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && (!sameOrigin || u.origin === location.origin) ? u.href : '';
}
catch {
    return '';
} }
export const assetUrl = asset => asset && typeof asset.url === 'string' && (asset.validationStatus === 'ready' || asset.validationStatus === undefined) ? safeUrl(asset.url, { sameOrigin: true }) : '';
export const money = (minor, currency = 'INR') => Number.isInteger(minor) ? new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: minor % 100 ? 2 : 0 }).format(minor / 100) : '';
export const date = value => value ? new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
export function icon(name) { const paths = { collection: '<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="3" y="15" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/>', media: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m3 17 5-5 4 4 3-3 6 6"/>', website: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11"/>', imports: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>', settings: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>', plus: '<path d="M12 4v16M4 12h16"/>', close: '<path d="m5 5 14 14M5 19 19 5"/>', play: '<path d="m9 5 11 7-11 7z"/>', external: '<path d="M14 3h7v7m0-7L11 13M10 5H4v15h15v-6"/>', check: '<path d="m4 12 5 5L20 6"/>', chevron: '<path d="m8 5 7 7-7 7"/>', arrowUp: '<path d="m6 14 6-6 6 6"/>', arrowDown: '<path d="m6 10 6 6 6-6"/>', trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>', shop: '<path d="M4 10v11h16V10M3 10l2-7h14l2 7M3 10c0 3 4 3 4 0 0 3 5 3 5 0 0 3 5 3 5 0 0 3 4 3 4 0M9 21v-7h6v7"/>', logout: '<path d="M9 4H4v16h5M13 7l5 5-5 5m-5-5h11"/>', image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 6-6 4 4 3-3 5 5"/>' }; return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.collection}</svg>`; }
export function toast(message, kind = 'info') { let t = $('#toast'); if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    t.setAttribute('role', 'status');
    document.body.append(t);
} t.className = `toast ${kind}`; t.textContent = message; t.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => t.hidden = true, 6000); }
export function setError(node, error) { node.textContent = error?.message || String(error || ''); node.hidden = !error; }
export function buttonBusy(button, busy, label) { if (!button)
    return; button.disabled = busy; if (busy) {
    button.dataset.original = button.textContent;
    button.textContent = label || 'Saving…';
}
else if (button.dataset.original) {
    button.textContent = button.dataset.original;
    delete button.dataset.original;
} }
export function emptyState(title, copy, action = '') { return `<div class="empty-state"><span class="empty-symbol">${icon('image')}</span><h3>${escape(title)}</h3><p>${escape(copy)}</p>${action}</div>`; }
export function mediaTile(asset, extra = '') { const src = assetUrl(asset); if (asset?.kind === 'video' && asset.validationStatus === 'pending')
    return `<div class="media-visual"><span class="image-unavailable">${icon('play')}<span>Video processing</span></span>${extra}</div>`; return `<div class="media-visual ${asset?.kind === 'video' ? 'is-video' : ''}">${src ? (asset.kind === 'video' ? `<video src="${escape(src)}" preload="metadata" muted playsinline></video><span class="play-mark">${icon('play')}</span>` : `<img src="${escape(src)}" alt="Original garment photo" loading="lazy">`) : `<span class="image-unavailable">${icon('image')}<span>Image unavailable</span></span>`}${extra}</div>`; }
export function enableImageFallback(root) { for (const image of $$('img', root))
    image.addEventListener('error', () => { const box = document.createElement('span'); box.className = 'image-unavailable'; box.innerHTML = `${icon('image')}<span>Image unavailable</span>`;
        if (image.hasAttribute('data-gallery-photo') && image.alt) box.lastElementChild.textContent = 'Image unavailable. ' + image.alt;
        image.replaceWith(box); }, { once: true }); }
