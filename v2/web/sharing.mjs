/** Shared public-product URLs and device sharing; neither path sends network requests. */
const PRODUCT_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const HISTORY_KEY = 'rdaiProductNavigation';

export function productUrl(slug, id, origin = globalThis.location?.origin) {
    if (typeof slug !== 'string' || slug.length < 3 || slug.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || typeof id !== 'string' || !PRODUCT_ID.test(id))
        throw new TypeError('Choose a saved shop and product to share.');
    const base = new URL(origin);
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password)
        throw new TypeError('Open the catalogue before sharing a product.');
    const url = new URL('/v2/s/' + encodeURIComponent(slug), base.origin);
    url.searchParams.set('product', id);
    return url.href;
}

async function copyUrl(url, navigator) {
    try {
        if (typeof navigator?.clipboard?.writeText === 'function') {
            await navigator.clipboard.writeText(url);
            return { status: 'copied', url };
        }
    }
    catch { /* A selectable link remains available when the browser denies clipboard access. */ }
    return { status: 'manual', url };
}

export async function copyProduct({ slug, id }, { navigator = globalThis.navigator, origin = globalThis.location?.origin } = {}) {
    return copyUrl(productUrl(slug, id, origin), navigator);
}

export async function shareProduct({ slug, id, title }, { navigator = globalThis.navigator, origin = globalThis.location?.origin } = {}) {
    const url = productUrl(slug, id, origin);
    if (typeof navigator?.share === 'function') {
        try {
            await navigator.share({ title: String(title || 'View product').trim().slice(0, 180), url });
            return { status: 'shared', url };
        }
        catch (error) {
            if (error?.name === 'AbortError')
                return { status: 'cancelled', url };
        }
    }
    return copyUrl(url, navigator);
}

/** One accessible fallback for seller cards and customer product details. */
export function showManualCopy({ url, title = 'Copy product link' }) {
    const opener = document.activeElement, dialog = document.createElement('dialog');
    dialog.className = 'share-link-dialog panel';
    dialog.style.width = 'min(520px, calc(100vw - 32px))';
    const heading = document.createElement('h2');
    heading.id = 'share-link-heading-' + crypto.randomUUID();
    heading.textContent = title;
    dialog.setAttribute('aria-labelledby', heading.id);
    const explanation = document.createElement('p');
    explanation.className = 'helper';
    explanation.textContent = 'Copy this product link to share it. Your browser did not allow automatic copying.';
    const label = document.createElement('label');
    label.className = 'field';
    label.append(document.createTextNode('Product link'));
    const input = document.createElement('input');
    input.type = 'text';
    input.readOnly = true;
    input.value = url;
    input.dataset.manualProductLink = '';
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'none');
    input.addEventListener('focus', () => input.select());
    label.append(input);
    const actions = document.createElement('div');
    actions.className = 'form-pair';
    const select = document.createElement('button'), done = document.createElement('button');
    select.type = done.type = 'button';
    select.className = 'button secondary';
    done.className = 'button primary';
    select.textContent = 'Select link';
    done.textContent = 'Close';
    const close = ({ restoreFocus = true } = {}) => {
        if (dialog.open)
            dialog.close();
        dialog.remove();
        if (restoreFocus && opener?.isConnected)
            opener.focus({ preventScroll: true });
    };
    select.onclick = () => { input.focus(); input.select(); };
    done.onclick = () => close();
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    actions.append(select, done);
    dialog.append(heading, explanation, label, actions);
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
    input.select();
    return close;
}

/** Old sample links used a fragment. Only the currently published revision can resolve it. */
export function restoreSampleLink(storefront, window = globalThis.window) {
    const url = new URL(window.location.href);
    const sampleId = url.hash.slice(1);
    if (!/^product-[a-f0-9]{12}$/.test(sampleId) || url.searchParams.has('product')) return;
    const id = storefront.legacyProductIds?.[sampleId];
    url.searchParams.set('product', PRODUCT_ID.test(id || '') && storefront.products.some(p => p.id === id) ? id : 'unavailable');
    url.hash = '';
    window.history.replaceState(window.history.state, '', url.href);
}

/** Product modals use browser history without backing away from an incoming link. */
export function createProductNavigation({ productIds, onChange, window = globalThis.window }) {
    const allowed = new Set(productIds), owner = crypto.randomUUID();
    let disposed = false, current = null, lastRequested, closing = false;
    const requested = () => {
        const id = new URL(window.location.href).searchParams.get('product');
        return allowed.has(id) ? id : null;
    };
    const sync = () => {
        if (disposed)
            return;
        const raw = new URL(window.location.href).searchParams.get('product'), next = requested();
        closing = false;
        if (next === current && raw === lastRequested)
            return;
        current = next;
        lastRequested = raw;
        onChange(next, { unavailable: raw !== null && !allowed.has(raw) });
    };
    const state = () => window.history.state && typeof window.history.state === 'object' && !Array.isArray(window.history.state) ? window.history.state : {};
    const open = id => {
        if (disposed || !allowed.has(id))
            return false;
        const url = new URL(window.location.href), previous = requested();
        if (url.searchParams.get('product') !== id) {
            url.searchParams.set('product', id);
            if (!previous)
                window.history.pushState({ ...state(), [HISTORY_KEY]: owner }, '', url.href);
            else
                window.history.replaceState(window.history.state, '', url.href);
        }
        sync();
        return true;
    };
    const close = () => {
        if (disposed || closing || !new URL(window.location.href).searchParams.has('product'))
            return;
        if (requested() && window.history.state?.[HISTORY_KEY] === owner) {
            closing = true;
            window.history.back();
            return;
        }
        const url = new URL(window.location.href);
        url.searchParams.delete('product');
        window.history.replaceState(window.history.state, '', url.href);
        sync();
    };
    window.addEventListener('popstate', sync);
    sync();
    return { open, close, current: () => current, dispose() { disposed = true; window.removeEventListener('popstate', sync); } };
}
