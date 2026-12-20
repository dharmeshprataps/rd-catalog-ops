import {isShopAddress} from '../shared/shop-address.mjs';
/** Shared public catalogue URLs and device sharing; neither path sends network requests. */
const ITEM_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const HISTORY_KEY = 'rdaiProductNavigation';

function itemUrl(kind, slug, id, origin) {
    if (!isShopAddress(slug) || typeof id !== 'string' || !ITEM_ID.test(id))
        throw new TypeError(`Choose a saved shop and ${kind} to share.`);
    const base = new URL(origin);
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password)
        throw new TypeError('Open the catalogue before sharing a link.');
    const url = new URL('/v2/s/' + encodeURIComponent(slug), base.origin);
    url.searchParams.set(kind, id);
    return url.href;
}

export function productUrl(slug, id, origin = globalThis.location?.origin) {
    return itemUrl('product', slug, id, origin);
}

export function collectionUrl(slug, id, origin = globalThis.location?.origin) {
    return itemUrl('collection', slug, id, origin);
}

export function shareableCollections(snapshot) {
    const sections = snapshot?.theme?.sections;
    if (Array.isArray(sections) && !sections.some(section => section.id === 'products' && section.enabled)) return [];
    const products = new Set((snapshot?.products || []).filter(product => product.status !== 'archived' && product.status !== 'draft').map(product => product.id));
    return (snapshot?.collections || []).filter(collection =>
        ITEM_ID.test(collection.id) && typeof collection.name === 'string' && collection.productIds?.some(id => products.has(id)));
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

export async function copyCollection({ slug, id }, { navigator = globalThis.navigator, origin = globalThis.location?.origin } = {}) {
    return copyUrl(collectionUrl(slug, id, origin), navigator);
}

export function shareProduct({ slug, id, title }, { navigator = globalThis.navigator, origin = globalThis.location?.origin } = {}) {
    return shareUrl(productUrl(slug, id, origin), title || 'View product', navigator);
}

export function shareCollection({ slug, id, title }, { navigator = globalThis.navigator, origin = globalThis.location?.origin } = {}) {
    return shareUrl(collectionUrl(slug, id, origin), title || 'View collection', navigator);
}

async function shareUrl(url, title, navigator) {
    if (typeof navigator?.share === 'function') {
        try {
            await navigator.share({ title: String(title).trim().slice(0, 180), url });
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
export function showManualCopy({ url, title = 'Copy product link', kind = 'product' }) {
    const opener = document.activeElement, dialog = document.createElement('dialog');
    dialog.className = 'share-link-dialog panel';
    dialog.style.width = 'min(520px, calc(100vw - 32px))';
    const heading = document.createElement('h2');
    heading.id = 'share-link-heading-' + crypto.randomUUID();
    heading.textContent = title;
    dialog.setAttribute('aria-labelledby', heading.id);
    const explanation = document.createElement('p');
    explanation.className = 'helper';
    explanation.textContent = 'Select and copy the link below.';
    const label = document.createElement('label');
    label.className = 'field';
    label.append(document.createTextNode(kind === 'collection' ? 'Collection link' : 'Product link'));
    const input = document.createElement('input');
    input.type = 'text';
    input.readOnly = true;
    input.value = url;
    input.dataset[kind === 'collection' ? 'manualCollectionLink' : 'manualProductLink'] = '';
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
    url.searchParams.set('product', ITEM_ID.test(id || '') && storefront.products.some(p => p.id === id) ? id : 'unavailable');
    url.hash = '';
    window.history.replaceState(window.history.state, '', url.href);
}

/** Product modals use browser history without backing away from an incoming link. */
export function createProductNavigation({ productIds, collectionIds = [], collectionProducts = new Map(), onChange, onCollectionChange, window = globalThis.window }) {
    const allowed = new Set(productIds), collections = new Set(collectionIds), owner = crypto.randomUUID();
    const members = new Map(Array.from(collectionProducts, ([id, ids]) => [id, new Set(ids)]));
    let disposed = false, current = null, lastRequested, lastCollection, closing = false;
    const canOpen = (id, collection) => allowed.has(id) && (collection === null ||
        (collections.has(collection) && members.get(collection)?.has(id) === true));
    const requested = params => {
        const id = params.get('product');
        return canOpen(id, params.get('collection')) ? id : null;
    };
    const sync = () => {
        if (disposed) return;
        const params = new URL(window.location.href).searchParams;
        const collection = params.get('collection'), raw = params.get('product'), next = requested(params);
        closing = false;
        if (collection !== lastCollection) {
            lastCollection = collection;
            onCollectionChange?.(collections.has(collection) ? collection : null,
                { unavailable: collection !== null && !collections.has(collection) });
        }
        if (next === current && raw === lastRequested) return;
        current = next;
        lastRequested = raw;
        onChange(next, { unavailable: raw !== null && !next });
    };
    const state = () => window.history.state && typeof window.history.state === 'object' && !Array.isArray(window.history.state) ? window.history.state : {};
    const open = id => {
        const url = new URL(window.location.href);
        if (disposed || !canOpen(id, url.searchParams.get('collection'))) return false;
        const previous = requested(url.searchParams);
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
        if (current && window.history.state?.[HISTORY_KEY] === owner) {
            closing = true;
            window.history.back();
            return;
        }
        const url = new URL(window.location.href);
        url.searchParams.delete('product');
        window.history.replaceState(window.history.state, '', url.href);
        sync();
    };
    const selectCollection = id => {
        if (disposed || (id !== null && !collections.has(id))) return false;
        const url = new URL(window.location.href);
        if (!url.searchParams.has('product') && url.searchParams.get('collection') === id) return true;
        url.searchParams.delete('product');
        if (id === null) url.searchParams.delete('collection');
        else url.searchParams.set('collection', id);
        const nextState = { ...state() };
        delete nextState[HISTORY_KEY];
        window.history.pushState(nextState, '', url.href);
        sync();
        return true;
    };
    window.addEventListener('popstate', sync);
    sync();
    return { open, close, selectCollection, current: () => current, dispose() { disposed = true; window.removeEventListener('popstate', sync); } };
}
