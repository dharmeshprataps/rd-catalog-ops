import { api } from './api.mjs';
import { shareProduct, copyProduct, showManualCopy, restoreSampleLink, createProductNavigation } from './sharing.mjs';
import { customerMeasurements } from './measurements.mjs';
import { $, $$, escape, safeUrl, assetUrl, money, icon, emptyState, enableImageFallback } from './dom.mjs';
const renderCleanups = new WeakMap();
const PALETTES = { rose: { bg: '#faf5f2', ink: '#322828', accent: '#744846', soft: '#f0e1dc' }, sand: { bg: '#f8f5ec', ink: '#353229', accent: '#746347', soft: '#e9e1d1' }, ink: { bg: '#f5f5f3', ink: '#202724', accent: '#283b34', soft: '#e0e5df' }, sage: { bg: '#f2f5ef', ink: '#28382d', accent: '#49684c', soft: '#e1e8dc' } };
export function productPhotos(product) { return (product.media || product.photos || []).filter(m => m.kind === 'photo' && assetUrl(m)); }
export function productVideos(product) { return (product.media || []).filter(m => m.kind === 'video' && m.validationStatus === 'ready' && assetUrl(m)); }
export function coverOf(product) { const photos = productPhotos(product); return photos.find(m => m.id === product.coverAssetId) || photos[0] || null; }
function price(product) { return product.priceOnRequest || product.priceMinor === null || product.priceMinor === undefined ? 'Price on request' : money(product.priceMinor, product.currency); }
function whatsapp(shop, product, purpose = 'enquiry') {
    const number = String(shop.whatsappNumber || '').replace(/\D/g, '');
    if (!/^[1-9]\d{7,14}$/.test(number))
        return '';
    const productUrl = new URL(`/v2/s/${shop.slug}${product ? '?product=' + encodeURIComponent(product.id) : ''}`, location.origin).href;
    const message = product ? purpose === 'measurements' ? `Hello, could you please confirm the measurements for ${product.title}? ${productUrl}` : `Hello, I’m interested in ${product.title}. ${productUrl}` : `Hello, I’d like to know more about your collection. ${productUrl}`;
    return `https://wa.me/${number}?text=${encodeURIComponent(message)}`;
}
function defaultTheme() { return { layout: 'boutique', palette: 'rose', font: 'serif', gridColumns: 2, imageFit: 'contain', imageAspect: 'portrait', headline: 'A collection worth discovering', subheading: 'Explore the pieces, find your favourite, and speak to us directly.', featuredProductIds: [], sections: [{ id: 'hero', enabled: true }, { id: 'featured', enabled: false }, { id: 'collections', enabled: true }, { id: 'products', enabled: true }, { id: 'reels', enabled: false }, { id: 'about', enabled: true }] }; }
function productCard(product, theme) { const cover = coverOf(product), src = assetUrl(cover); return `<article class="sf-product" data-product="${escape(product.id)}"><button class="sf-cover" type="button" data-open-product="${escape(product.id)}" aria-label="View ${escape(product.title)}">${src ? `<img src="${escape(src)}" alt="${escape(product.title)}" loading="lazy">` : `<span class="image-unavailable">${icon('image')}<span>Image unavailable</span></span>`}${productVideos(product).length ? `<span class="sf-video-label">${icon('play')} Video</span>` : ''}</button><div class="sf-product-copy"><p class="sf-product-type">${escape(product.colour || product.fabric || 'THE COLLECTION')}</p><button class="sf-product-title" data-open-product="${escape(product.id)}">${escape(product.title)}</button><p class="sf-price">${escape(price(product))}</p></div></article>`; }
export function renderStorefront(container, snapshot, { preview = false, onEvent } = {}) {
    renderCleanups.get(container)?.();
    const shop = snapshot.shop || {}, theme = { ...defaultTheme(), ...(snapshot.theme || {}) }, products = (snapshot.products || []).filter(p => p.status !== 'archived'), collections = snapshot.collections || [], palette = PALETTES[theme.palette] || PALETTES.rose;
    const lookup = new Map(products.map(p => [p.id, p]));
    let filter = '', search = '', navigation = null, activeDialog = null, opener = null;
    container.className = `storefront sf-layout-${['boutique', 'editorial', 'minimal'].includes(theme.layout) ? theme.layout : 'boutique'} sf-font-${theme.font === 'sans' ? 'sans' : 'serif'} ${preview ? 'is-preview' : ''}`;
    for (const [key, value] of Object.entries(palette))
        container.style.setProperty('--sf-' + key, value);
    container.style.setProperty('--sf-cols', String([1, 2, 3].includes(theme.gridColumns) ? theme.gridColumns : 2));
    container.style.setProperty('--sf-fit', theme.imageFit === 'cover' ? 'cover' : 'contain');
    container.style.setProperty('--sf-aspect', theme.imageAspect === 'square' ? '1 / 1' : '3 / 4');
    const logo = shop.logo?.url || snapshot.assets?.find(a => a.id === shop.logoAssetId)?.url, hero = shop.hero?.url || snapshot.assets?.find(a => a.id === shop.heroAssetId)?.url, heroSrc = safeUrl(hero, { sameOrigin: true }), logoSrc = safeUrl(logo, { sameOrigin: true });
    const contact = whatsapp(shop), brand = escape(shop.name || 'The collection');
    const heroHTML = `<section class="sf-hero ${heroSrc ? 'has-image' : ''}"><div class="sf-hero-copy"><p class="sf-eyebrow">${escape(shop.instagramHandle ? '@' + shop.instagramHandle.replace(/^@/, '') : 'A PERSONAL COLLECTION')}</p><h1>${escape(theme.headline || shop.name || 'A collection worth discovering')}</h1><p>${escape(theme.subheading || shop.description || 'Thoughtfully chosen pieces. Explore the details and find something that feels like you.')}</p><a class="sf-button" href="#shop-products">Explore the collection ${icon('chevron')}</a></div>${heroSrc ? `<div class="sf-hero-image"><img src="${escape(heroSrc)}" alt="${brand}" fetchpriority="high"></div>` : `<div class="sf-hero-type" aria-hidden="true"><span>the</span><strong>collection</strong><span>chosen with care</span></div>`}</section>`;
    const featured = products.filter(p => (theme.featuredProductIds || []).includes(p.id));
    const collectionHTML = collections.length ? `<section class="sf-section sf-collections"><div class="sf-section-head"><div><p class="sf-eyebrow">FIND YOUR EDIT</p><h2>Shop by collection</h2></div></div><div class="sf-collection-list"><button type="button" data-collection="" class="selected">All pieces</button>${collections.map(c => `<button type="button" data-collection="${escape(c.id)}">${escape(c.name)} <span>${c.productIds?.filter(id => lookup.has(id)).length || 0}</span></button>`).join('')}</div></section>` : '';
    const productsHTML = `<section class="sf-section" id="shop-products"><div class="sf-section-head"><div><p class="sf-eyebrow">MADE TO BE DISCOVERED</p><h2>${theme.layout === 'editorial' ? 'The latest edit' : 'Our collection'}</h2><p class="sf-result-count">${products.length} ${products.length === 1 ? 'piece' : 'pieces'} to explore</p></div><label class="sf-search"><span class="visually-hidden">Find a product</span><input type="search" placeholder="Find something you love" aria-label="Find a product"></label></div><div class="sf-product-grid">${products.map(p => productCard(p, theme)).join('')}</div>${!products.length ? emptyState('A new collection is on its way.', 'Check back soon for the latest pieces.') : ''}</section>`;
    const videos = products.flatMap(p => productVideos(p).map(video => ({ product: p, video }))).slice(0, 6);
    const reelsHTML = videos.length ? `<section class="sf-section"><div class="sf-section-head"><div><p class="sf-eyebrow">IN MOTION</p><h2>See the details come alive</h2></div></div><div class="sf-reel-grid">${videos.map(({ product, video }) => `<article><video src="${escape(assetUrl(video))}" controls preload="none" playsinline aria-label="Video of ${escape(product.title)}"></video><button data-open-product="${escape(product.id)}">${escape(product.title)}</button></article>`).join('')}</div></section>` : '';
    const sections = { hero: heroHTML, featured: featured.length ? `<section class="sf-section"><div class="sf-section-head"><div><p class="sf-eyebrow">SELECTED FOR YOU</p><h2>Our favourites</h2></div></div><div class="sf-product-grid">${featured.map(p => productCard(p, theme)).join('')}</div></section>` : '', collections: collectionHTML, products: productsHTML, reels: reelsHTML, about: `<section class="sf-about"><p class="sf-eyebrow">A NOTE FROM ${brand}</p><h2>There’s a story in every piece.</h2><p>${escape(shop.description || 'Discover the collection at your own pace. When something catches your eye, speak to us directly for the details.')}</p>${contact ? `<a class="sf-button" href="${escape(contact)}" target="_blank" rel="noopener noreferrer" data-whatsapp>Speak to us on WhatsApp ${icon('external')}</a>` : ''}</section>` };
    container.innerHTML = `${preview ? '<div class="sf-preview-banner">Private preview · Your saved draft</div>' : ''}<header class="sf-header"><a href="#" class="sf-brand">${logoSrc ? `<img src="${escape(logoSrc)}" alt="${brand}">` : `<span>${brand}</span>`}</a><nav aria-label="Shop navigation"><a href="#shop-products">Collection</a>${contact ? `<a href="${escape(contact)}" target="_blank" rel="noopener noreferrer" data-whatsapp>Contact us ${icon('external')}</a>` : ''}</nav></header><main>${(theme.sections || defaultTheme().sections).filter(s => s.enabled && sections[s.id]).map(s => sections[s.id]).join('')}</main><footer class="sf-footer"><span>${brand}</span><span>Original pieces. A direct connection.</span></footer>`;
    if (!preview) {
        const notice = document.createElement('section');
        notice.className = 'sf-section';
        notice.id = 'sf-unavailable-product';
        notice.setAttribute('role', 'status');
        notice.hidden = true;
        notice.innerHTML = '<p>This product is no longer available in this collection.</p><button type="button" class="button secondary" data-browse-collection>Browse the collection</button>';
        $('.sf-header', container).after(notice);
    }
    enableImageFallback(container);
    const showProduct = (id, { unavailable = false } = {}) => {
        activeDialog?.({ restoreFocus: !id });
        activeDialog = null;
        const notice = $('#sf-unavailable-product', container);
        if (notice)
            notice.hidden = !unavailable;
        if (!id)
            return;
        const product = lookup.get(id);
        if (!product)
            return;
        const returnFocus = opener?.isConnected ? opener : $$('[data-open-product]', container).find(button => button.dataset.openProduct === id);
        activeDialog = openProduct(product, shop, theme, { preview, onEvent, returnFocus, onClose: () => { if (preview) { activeDialog?.(); activeDialog = null; } else navigation?.close(); } });
        if (!preview)
            onEvent?.('product_view', id);
    };
    if (!preview)
        navigation = createProductNavigation({ productIds: lookup.keys(), onChange: showProduct });
    const updateGrid = () => { const ids = filter ? collections.find(c => c.id === filter)?.productIds || [] : null; const filtered = products.filter(p => (!ids || ids.includes(p.id)) && (!search || [p.title, p.description, p.colour, p.fabric].join(' ').toLowerCase().includes(search))); const grid = $('#shop-products .sf-product-grid', container); if (grid) {
        grid.innerHTML = filtered.map(p => productCard(p, theme)).join('') || '<p class="sf-no-results">No pieces match your search.</p>';
        enableImageFallback(grid);
    } const count = $('.sf-result-count', container); if (count)
        count.textContent = `${filtered.length} ${filtered.length === 1 ? 'piece' : 'pieces'} to explore`; };
    $('.sf-search input', container)?.addEventListener('input', e => { search = e.target.value.trim().toLowerCase(); updateGrid(); });
    const handleClick = event => { const open = event.target.closest('[data-open-product]'); if (open) {
        const p = lookup.get(open.dataset.openProduct);
        if (p) {
            opener = open;
            if (preview)
                showProduct(p.id);
            else
                navigation.open(p.id);
        }
        return;
    } if (event.target.closest('[data-browse-collection]')) {
        navigation?.close();
        $('#shop-products', container)?.scrollIntoView({ behavior: 'smooth' });
        return;
    } const collection = event.target.closest('[data-collection]'); if (collection) {
        filter = collection.dataset.collection;
        $$('[data-collection]', container).forEach(b => b.classList.toggle('selected', b === collection));
        updateGrid();
        $('#shop-products', container)?.scrollIntoView({ behavior: 'smooth' });
    } if (event.target.closest('[data-whatsapp]') && !preview)
        onEvent?.('whatsapp_click', null); };
    container.addEventListener('click', handleClick);
    for (const video of $$('video', container))
        video.addEventListener('play', () => { for (const other of $$('video', container))
            if (other !== video)
                other.pause(); if (!preview)
            onEvent?.('reel_play', null); });
    const cleanup = () => { navigation?.dispose(); activeDialog?.({ restoreFocus: false }); activeDialog = null; container.removeEventListener('click', handleClick); for (const v of $$('video', container))
        v.pause(); };
    renderCleanups.set(container, cleanup);
    return cleanup;
}
function openProduct(product, shop, theme, { preview = false, onEvent, onClose, returnFocus } = {}) {
    let dialog = $('#v2-product-dialog');
    if (dialog) {
        for (const v of $$('video', dialog))
            v.pause();
        dialog.remove();
    }
    dialog = document.createElement('dialog');
    dialog.id = 'v2-product-dialog';
    dialog.className = 'sf-product-dialog';
    const photos = productPhotos(product), videos = productVideos(product), contact = whatsapp(shop, product), measurementContact = whatsapp(shop, product, 'measurements');
    let index = 0, disposed = false, sharing = false, closeManualCopy = null;
    const reelUrls = (product.reelUrls || product.sources?.map(s => s.url) || []).map(url => safeUrl(url)).filter(url => { try {
        return ['www.instagram.com', 'instagram.com'].includes(new URL(url).hostname);
    }
    catch {
        return false;
    } });
    dialog.innerHTML = `<button class="dialog-close" aria-label="Close product">${icon('close')}</button><div class="sf-product-detail"><div class="sf-detail-gallery"><div class="sf-detail-main">${photos.length ? `<img src="${escape(assetUrl(photos[0]))}" alt="${escape(product.title)}">` : '<span class="image-unavailable">Image unavailable</span>'}</div>${photos.length > 1 ? `<div class="sf-thumbnails">${photos.map((p, i) => `<button type="button" data-photo="${i}" aria-label="View photo ${i + 1}" class="${!i ? 'selected' : ''}"><img src="${escape(assetUrl(p))}" alt=""></button>`).join('')}</div>` : ''}${videos.map(v => `<video controls preload="none" playsinline src="${escape(assetUrl(v))}" aria-label="${escape(product.title)} video"></video>`).join('')}</div><div class="sf-detail-copy"><p class="sf-eyebrow">${escape(shop.name)}</p><h1 id="v2-product-title">${escape(product.title)}</h1><p class="sf-detail-price">${escape(price(product))}</p>${product.description ? `<p class="sf-description">${escape(product.description)}</p>` : ''}<dl>${[['Colour', product.colour], ['Fabric', product.fabric], ['Work', product.work], ['Sizes', (product.sizes || []).join(' · ')], ['Availability', product.availability]].filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${escape(v)}</dd></div>`).join('')}</dl>${customerMeasurements(product, { askUrl: measurementContact })}${contact ? `<a class="sf-button full" href="${escape(contact)}" target="_blank" rel="noopener noreferrer" data-detail-whatsapp>Enquire on WhatsApp ${icon('external')}</a>` : '<p class="muted">Contact details will be available soon.</p>'}${preview ? '' : '<div class="form-pair"><button type="button" class="button secondary" data-share-product>Share product</button><button type="button" class="button secondary" data-copy-product>Copy link</button></div><p class="helper" data-share-status role="status" aria-live="polite" hidden></p>'}${reelUrls.map(url => `<a class="sf-original" href="${escape(url)}" target="_blank" rel="noopener noreferrer">View original Instagram post ${icon('external')}</a>`).join('')}<p class="sf-direct-note">A direct conversation with the seller. No checkout required.</p></div></div>`;
    dialog.setAttribute('aria-labelledby', 'v2-product-title');
    document.body.append(dialog);
    enableImageFallback(dialog);
    dialog.showModal();
    const dispose = ({ restoreFocus = true } = {}) => {
        if (disposed)
            return;
        disposed = true;
        closeManualCopy?.({ restoreFocus: false });
        for (const video of $$('video', dialog))
            video.pause();
        if (dialog.open)
            dialog.close();
        dialog.remove();
        if (restoreFocus && returnFocus?.isConnected)
            returnFocus.focus({ preventScroll: true });
    };
    const requestClose = () => onClose ? onClose() : dispose();
    $('.dialog-close', dialog).onclick = requestClose;
    dialog.addEventListener('click', e => { if (e.target === dialog)
        requestClose(); const b = e.target.closest('[data-photo]'); if (b) {
        index = Number(b.dataset.photo);
        $('.sf-detail-main img', dialog).src = assetUrl(photos[index]);
        $$('[data-photo]', dialog).forEach(t => t.classList.toggle('selected', t === b));
    } if (e.target.closest('[data-detail-whatsapp],[data-ask-measurements]') && !preview)
        onEvent?.('whatsapp_click', product.id); });
    dialog.addEventListener('cancel', event => { event.preventDefault(); requestClose(); });
    for (const v of $$('video', dialog))
        v.addEventListener('play', () => { for (const other of $$('video', dialog))
            if (other !== v)
                other.pause(); if (!preview)
            onEvent?.('reel_play', product.id); });
    if (!preview) {
        const buttons = $$('[data-share-product],[data-copy-product]', dialog), status = $('[data-share-status]', dialog);
        const share = async copy => {
            if (sharing || disposed)
                return;
            sharing = true;
            buttons.forEach(button => button.disabled = true);
            status.hidden = true;
            try {
                const result = await (copy ? copyProduct : shareProduct)({ slug: shop.slug, id: product.id, title: product.title });
                if (disposed)
                    return;
                if (result.status === 'manual') {
                    closeManualCopy?.({ restoreFocus: false });
                    closeManualCopy = showManualCopy({ url: result.url });
                }
                else if (result.status !== 'cancelled') {
                    status.textContent = result.status === 'shared' ? 'Product shared.' : 'Product link copied.';
                    status.hidden = false;
                }
            }
            catch {
                if (!disposed) {
                    status.textContent = 'The product link could not be prepared. Please reopen this product and try again.';
                    status.hidden = false;
                }
            }
            finally {
                sharing = false;
                if (!disposed)
                    buttons.forEach(button => button.disabled = false);
            }
        };
        $('[data-share-product]', dialog).onclick = () => share(false);
        $('[data-copy-product]', dialog).onclick = () => share(true);
    }
    return dispose;
}
export async function startStorefront(root) { const slug = decodeURIComponent(location.pathname.split('/').filter(Boolean).at(-1)); try {
    const data = await api('/storefront/' + encodeURIComponent(slug));
    restoreSampleLink(data.storefront);
    document.title = `${data.storefront.shop.name} · The collection`;
    const meta = document.querySelector('meta[name="robots"]');
    if (meta)
        meta.content = 'index,follow';
    api('/storefront/' + encodeURIComponent(slug) + '/events', { method: 'POST', data: { type: 'page_view', productId: null } }).catch(() => { });
    renderStorefront(root, data.storefront, { onEvent: (type, productId) => { api('/storefront/' + encodeURIComponent(slug) + '/events', { method: 'POST', data: { type, productId } }).catch(() => { }); } });
}
catch (error) {
    document.title = 'The collection';
    root.innerHTML = `<main id="main" class="sf-unpublished"><p class="eyebrow">A COLLECTION IN THE MAKING</p><h1>This shop is getting ready.</h1><p>${escape(error.status === 404 ? 'The seller hasn’t published their collection yet. Please check back soon.' : error.message)}</p></main>`;
} }
