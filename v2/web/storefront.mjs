import { api } from './api.mjs';
import { shareProduct, copyProduct, shareCollection, copyCollection, shareableCollections, showManualCopy, restoreSampleLink, createProductNavigation } from './sharing.mjs';
import { customerMeasurements } from './measurements.mjs';
import { $, $$, escape, safeUrl, assetUrl, money, icon, emptyState, enableImageFallback } from './dom.mjs';
const renderCleanups = new WeakMap();
const PALETTES = { rose: { bg: '#faf5f2', ink: '#322828', accent: '#744846', soft: '#f0e1dc' }, sand: { bg: '#f8f5ec', ink: '#353229', accent: '#746347', soft: '#e9e1d1' }, ink: { bg: '#f5f5f3', ink: '#202724', accent: '#283b34', soft: '#e0e5df' }, sage: { bg: '#f2f5ef', ink: '#28382d', accent: '#49684c', soft: '#e1e8dc' } };
export function productPhotos(product) { return (product.media || product.photos || []).filter(m => m.kind === 'photo' && assetUrl(m)); }
export function productVideos(product) { return (product.media || []).filter(m => m.kind === 'video' && m.validationStatus === 'ready' && assetUrl(m)); }
export function coverOf(product) { const photos = productPhotos(product); return photos.find(m => m.id === product.coverAssetId) || photos[0] || null; }
function photoDescription(photo) {
    return typeof photo?.altText === 'string' ? photo.altText.trim() : '';
}
function galleryPhotoAlt(product, photos, index) {
    return photoDescription(photos[index]) || `${product.title} · photo ${index + 1} of ${photos.length}`;
}
function galleryThumbnails(photos) {
    if (photos.length < 2) return '';
    const buttons = photos.map((photo, index) => {
        const description = photoDescription(photo);
        const label = `View photo ${index + 1} of ${photos.length}${description ? ': ' + description : ''}`;
        return `<button type="button" data-photo="${index}" aria-label="${escape(label)}" aria-pressed="${index === 0}" class="${index === 0 ? 'selected' : ''}"><img src="${escape(assetUrl(photo))}" alt=""></button>`;
    });
    return `<div class="sf-thumbnails" role="group" aria-label="Product photos">${buttons.join('')}</div>`;
}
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
function productCard(product, theme) { const cover = coverOf(product), src = assetUrl(cover); return `<article class="sf-product" data-product="${escape(product.id)}"><button class="sf-cover" type="button" data-open-product="${escape(product.id)}" aria-label="View ${escape(product.title)}">${src ? `<img src="${escape(src)}" alt="${escape(photoDescription(cover) || product.title)}" loading="lazy">` : `<span class="image-unavailable">${icon('image')}<span>Image unavailable</span></span>`}${productVideos(product).length ? `<span class="sf-video-label">${icon('play')} Video</span>` : ''}</button><div class="sf-product-copy"><p class="sf-product-type">${escape(product.colour || product.fabric || 'THE COLLECTION')}</p><button class="sf-product-title" data-open-product="${escape(product.id)}">${escape(product.title)}</button><p class="sf-price">${escape(price(product))}</p></div></article>`; }
export function renderStorefront(container, snapshot, { preview = false, onEvent } = {}) {
    renderCleanups.get(container)?.();
    const shop = snapshot.shop || {}, theme = { ...defaultTheme(), ...(snapshot.theme || {}) }, products = (snapshot.products || []).filter(p => p.status !== 'archived' && (preview || p.status !== 'draft')), palette = PALETTES[theme.palette] || PALETTES.rose;
    const lookup = new Map(products.map(product => [product.id, product])), collections = preview ? snapshot.collections || [] : shareableCollections(snapshot), collectionLookup = new Map(collections.map(collection => [collection.id, collection]));
    const sectionsConfig = theme.sections || defaultTheme().sections, productsEnabled = sectionsConfig.some(section => section.id === 'products' && section.enabled);
    const collectionProducts = new Map(collections.map(collection => [collection.id, [...new Set(collection.productIds || [])].filter(id => lookup.has(id))]));
    const incoming = !preview ? new URL(location.href).searchParams : null, requestedCollection = incoming?.get('collection');
    let filter = requestedCollection && collectionLookup.has(requestedCollection) ? requestedCollection : '', collectionUnavailable = !preview && incoming.has('collection') && !collectionLookup.has(requestedCollection), search = '', navigation = null, activeDialog = null, opener = null, disposed = false, collectionSharing = false, closeManualCollection = null;
    container.className = `storefront sf-layout-${['boutique', 'editorial', 'minimal'].includes(theme.layout) ? theme.layout : 'boutique'} sf-font-${theme.font === 'sans' ? 'sans' : 'serif'} ${preview ? 'is-preview' : ''}`;
    for (const [key, value] of Object.entries(palette)) container.style.setProperty('--sf-' + key, value);
    container.style.setProperty('--sf-cols', String([1, 2, 3].includes(theme.gridColumns) ? theme.gridColumns : 2));
    container.style.setProperty('--sf-fit', theme.imageFit === 'cover' ? 'cover' : 'contain');
    container.style.setProperty('--sf-aspect', theme.imageAspect === 'square' ? '1 / 1' : '3 / 4');
    const logo = shop.logo?.url || snapshot.assets?.find(asset => asset.id === shop.logoAssetId)?.url, hero = shop.hero?.url || snapshot.assets?.find(asset => asset.id === shop.heroAssetId)?.url, heroSrc = safeUrl(hero, {sameOrigin: true}), logoSrc = safeUrl(logo, {sameOrigin: true}), contact = whatsapp(shop), brand = escape(shop.name || 'The collection');
    const heroHTML = `<section class="sf-hero ${heroSrc ? 'has-image' : ''}" data-sf-section="hero"><div class="sf-hero-copy"><p class="sf-eyebrow">${escape(shop.instagramHandle ? '@' + shop.instagramHandle.replace(/^@/, '') : 'A PERSONAL COLLECTION')}</p><h1>${escape(theme.headline || shop.name || 'A collection worth discovering')}</h1><p>${escape(theme.subheading || shop.description || 'Thoughtfully chosen pieces. Explore the details and find something that feels like you.')}</p>${productsEnabled ? `<a class="sf-button" href="#shop-products">Explore the collection ${icon('chevron')}</a>` : ''}</div>${heroSrc ? `<div class="sf-hero-image"><img src="${escape(heroSrc)}" alt="${brand}" fetchpriority="high"></div>` : `<div class="sf-hero-type" aria-hidden="true"><span>the</span><strong>collection</strong><span>chosen with care</span></div>`}</section>`;
    const collectionHTML = collections.length ? `<section class="sf-section sf-collections"><div class="sf-section-head"><div><p class="sf-eyebrow">FIND YOUR EDIT</p><h2>Shop by collection</h2></div></div><div class="sf-collection-list" role="group" aria-label="Choose a collection"><button type="button" data-collection="">All pieces</button>${collections.map(collection => `<button type="button" data-collection="${escape(collection.id)}">${escape(collection.name)} <span>${collectionProducts.get(collection.id).length}</span></button>`).join('')}</div></section>` : '';
    const productsHTML = `<section class="sf-section" id="shop-products" data-sf-section="products"><div class="sf-section-head"><div><p class="sf-eyebrow">MADE TO BE DISCOVERED</p><h2>${theme.layout === 'editorial' ? 'The latest edit' : 'Our collection'}</h2><p class="sf-result-count" role="status"></p></div><label class="sf-search"><span class="visually-hidden">Find a product</span><input type="search" placeholder="Find something you love" aria-label="Find a product"></label></div><div class="sf-product-grid"></div></section>`;
    const sections = {
        hero: heroHTML,
        featured: '<section class="sf-section" data-sf-section="featured"><div class="sf-section-head"><div><p class="sf-eyebrow">SELECTED FOR YOU</p><h2>Our favourites</h2></div></div><div class="sf-product-grid" data-featured-grid></div></section>',
        collections: collectionHTML,
        products: productsHTML,
        reels: '<section class="sf-section" data-sf-section="reels"><div class="sf-section-head"><div><p class="sf-eyebrow">IN MOTION</p><h2>See the details come alive</h2></div></div><div class="sf-reel-grid"></div></section>',
        about: `<section class="sf-about"><p class="sf-eyebrow">A NOTE FROM ${brand}</p><h2>There’s a story in every piece.</h2><p>${escape(shop.description || 'Discover the collection at your own pace. When something catches your eye, speak to us directly for the details.')}</p>${contact ? `<a class="sf-button" href="${escape(contact)}" target="_blank" rel="noopener noreferrer" data-whatsapp>Speak to us on WhatsApp ${icon('external')}</a>` : ''}</section>`
    };
    container.innerHTML = `${preview ? '<div class="sf-preview-banner">Private preview · Your saved draft</div>' : ''}<header class="sf-header"><a href="#" class="sf-brand">${logoSrc ? `<img src="${escape(logoSrc)}" alt="${brand}">` : `<span>${brand}</span>`}</a><nav aria-label="Shop navigation">${productsEnabled ? '<a href="#shop-products">Collection</a>' : ''}${contact ? `<a href="${escape(contact)}" target="_blank" rel="noopener noreferrer" data-whatsapp>Contact us ${icon('external')}</a>` : ''}</nav></header><main><section class="sf-section sf-collection-context" id="sf-selected-collection" hidden aria-labelledby="sf-collection-title"><p class="sf-eyebrow">SELECTED COLLECTION</p><h1 id="sf-collection-title" tabindex="-1"></h1><p class="sf-collection-count"></p><div class="sf-collection-actions">${preview ? '' : '<button type="button" class="sf-button" data-share-collection>Share collection</button><button type="button" class="button secondary" data-copy-collection>Copy link</button>'}<button type="button" class="quiet-link" data-browse-all-pieces>View all pieces</button></div><p class="helper" data-collection-share-status role="status" hidden></p></section><section class="sf-section sf-collection-unavailable" id="sf-unavailable-collection" hidden role="status"><h1>This collection is no longer available.</h1><p>Browse the seller’s current pieces to find something you like.</p><button type="button" class="sf-button" data-browse-all-pieces>Browse all pieces</button></section>${!preview ? '<section class="sf-section" id="sf-unavailable-product" role="status" hidden><p>This product is no longer available in this collection.</p><button type="button" class="button secondary" data-browse-collection>Browse the collection</button></section>' : ''}${sectionsConfig.filter(section => section.enabled && sections[section.id]).map(section => sections[section.id]).join('')}</main><footer class="sf-footer"><span>${brand}</span><span>Original pieces. A direct connection.</span></footer>`;
    const drawContent = () => {
        const selected = collectionLookup.get(filter), ids = filter ? collectionProducts.get(filter) || [] : null, base = collectionUnavailable ? [] : ids ? ids.map(id => lookup.get(id)).filter(Boolean) : products;
        const filtered = base.filter(product => !search || [product.title, product.description, product.colour, product.fabric].join(' ').toLowerCase().includes(search));
        const title = $('#sf-collection-title', container), context = $('#sf-selected-collection', container);
        context.hidden = !selected || collectionUnavailable;
        title.textContent = selected?.name || '';
        $('.sf-collection-count', container).textContent = `${base.length} ${base.length === 1 ? 'piece' : 'pieces'} in this collection`;
        $('#sf-unavailable-collection', container).hidden = !collectionUnavailable;
        const heroSection = $('[data-sf-section="hero"]', container); if (heroSection) heroSection.hidden = Boolean(filter || collectionUnavailable);
        const productsSection = $('[data-sf-section="products"]', container); if (productsSection) productsSection.hidden = collectionUnavailable;
        const grid = $('#shop-products .sf-product-grid', container);
        if (grid) grid.innerHTML = filtered.map(product => productCard(product, theme)).join('') || `<p class="sf-no-results">${search ? 'No pieces match your search.' : filter ? 'There are no pieces in this collection right now.' : 'A new collection is on its way. Check back soon for the latest pieces.'}</p>`;
        const count = $('.sf-result-count', container); if (count) count.textContent = `${filtered.length} ${filtered.length === 1 ? 'piece' : 'pieces'} to explore`;
        const featured = filtered.filter(product => (theme.featuredProductIds || []).includes(product.id)), featuredSection = $('[data-sf-section="featured"]', container);
        if (featuredSection) { featuredSection.hidden = collectionUnavailable || !featured.length; $('[data-featured-grid]', featuredSection).innerHTML = featured.map(product => productCard(product, theme)).join(''); }
        const videos = filtered.flatMap(product => productVideos(product).map(video => ({product,video}))).slice(0, 6), reelSection = $('[data-sf-section="reels"]', container);
        if (reelSection) { for (const video of $$('video', reelSection)) video.pause(); reelSection.hidden = collectionUnavailable || !videos.length; $('.sf-reel-grid', reelSection).innerHTML = videos.map(({product,video}) => `<article data-reel-product="${escape(product.id)}"><video src="${escape(assetUrl(video))}" controls preload="none" playsinline aria-label="Video of ${escape(product.title)}"></video><button data-open-product="${escape(product.id)}">${escape(product.title)}</button></article>`).join(''); }
        for (const button of $$('[data-collection]', container)) { const selected = !collectionUnavailable && button.dataset.collection === filter; button.classList.toggle('selected', selected); button.setAttribute('aria-pressed', String(selected)); }
        enableImageFallback(container);
    };
    const collectionChanged = (id, {unavailable = false} = {}) => {
        closeManualCollection?.({restoreFocus:false}); closeManualCollection = null;
        filter = id || ''; collectionUnavailable = unavailable; search = '';
        const searchInput = $('.sf-search input', container); if (searchInput) searchInput.value = '';
        const status = $('[data-collection-share-status]', container); if (status) { status.hidden = true; status.textContent = ''; }
        drawContent();
    };
    const showProduct = (id, {unavailable = false} = {}) => {
        activeDialog?.({restoreFocus:!id}); activeDialog = null;
        const permitted = !collectionUnavailable && (!filter || (collectionProducts.get(filter) || []).includes(id)), notice = $('#sf-unavailable-product', container);
        if (notice) notice.hidden = collectionUnavailable || !(unavailable || id && !permitted);
        if (!id || !permitted) return;
        const product = lookup.get(id); if (!product) return;
        for(const video of $$('video',container))video.pause();
        const returnFocus = opener?.isConnected ? opener : $$('[data-open-product]', container).find(button => button.dataset.openProduct === id);
        activeDialog = openProduct(product, shop, theme, {preview,onEvent,returnFocus,onClose:()=>{if(preview){activeDialog?.();activeDialog=null;}else navigation?.close();}});
        if (!preview) onEvent?.('product_view', id);
    };
    drawContent();
    if (!preview) navigation = createProductNavigation({productIds:lookup.keys(),collectionIds:collectionLookup.keys(),collectionProducts,onCollectionChange:collectionChanged,onChange:showProduct});
    $('.sf-search input', container)?.addEventListener('input', event => {search=event.target.value.trim().toLowerCase();drawContent();});
    const shareSelected = async copyOnly => {
        if (preview || collectionSharing || collectionUnavailable || !collectionLookup.has(filter)) return;
        const id=filter, buttons=$$('[data-share-collection],[data-copy-collection]',container), status=$('[data-collection-share-status]',container);
        collectionSharing=true;buttons.forEach(button=>button.disabled=true);
        try {
            const fresh = (await api('/storefront/' + encodeURIComponent(shop.slug))).storefront;
            if(disposed||filter!==id||collectionUnavailable)return;
            if(fresh?.shop?.id!==shop.id)throw Error('The published shop changed.');
            const collection=shareableCollections(fresh).find(item=>item.id===id);
            if(!collection){status.textContent='This collection is no longer available. Reopen the website to see the current collections.';status.hidden=false;return;}
            const result=await (copyOnly?copyCollection:shareCollection)({slug:fresh.shop.slug,id,title:collection.name});
            if(disposed||filter!==id||collectionUnavailable)return;
            if(result.status==='manual'){closeManualCollection?.({restoreFocus:false});closeManualCollection=showManualCopy({url:result.url,title:collection.name,kind:'collection'});}
            else if(result.status!=='cancelled'){status.textContent=result.status==='shared'?'Collection shared.':'Collection link copied.';status.hidden=false;}
        }catch{if(!disposed&&filter===id){status.textContent='The collection link could not be prepared. Reopen this collection and try again.';status.hidden=false;}}
        finally{collectionSharing=false;if(!disposed)buttons.forEach(button=>button.disabled=false);}
    };
    const handleClick = event => {
        const previewAnchor=preview&&event.target.closest('a[href="#"],a[href="#shop-products"]');
        if(previewAnchor){event.preventDefault();const target=previewAnchor.getAttribute('href')==='#shop-products'?$('#shop-products',container):container;target?.scrollIntoView({behavior:'smooth',block:'start'});return;}
        const open=event.target.closest('[data-open-product]');
        if(open){const product=lookup.get(open.dataset.openProduct);if(product){opener=open;if(preview)showProduct(product.id);else navigation.open(product.id);}return;}
        if(event.target.closest('[data-share-collection]')){shareSelected(false);return;}
        if(event.target.closest('[data-copy-collection]')){shareSelected(true);return;}
        if(event.target.closest('[data-browse-all-pieces]')){if(preview)collectionChanged(null);else navigation.selectCollection(null);$('#shop-products',container)?.scrollIntoView({behavior:'smooth'});return;}
        if(event.target.closest('[data-browse-collection]')){navigation?.close();$('#shop-products',container)?.scrollIntoView({behavior:'smooth'});return;}
        const collection=event.target.closest('[data-collection]');
        if(collection){const id=collection.dataset.collection||null;if(preview)collectionChanged(id);else navigation.selectCollection(id);$('#shop-products',container)?.scrollIntoView({behavior:'smooth'});return;}
        if(event.target.closest('[data-whatsapp]')&&!preview)onEvent?.('whatsapp_click',null);
    };
    const handlePlay = event => {
        const video = event.target;
        if (video.tagName !== 'VIDEO') return;
        for (const other of $$('video', container)) {
            if (other !== video) other.pause();
        }
        const productId = video.closest('[data-reel-product]')?.dataset.reelProduct;
        if (!preview && lookup.has(productId)) onEvent?.('reel_play', productId);
    };
    container.addEventListener('click',handleClick);container.addEventListener('play',handlePlay,true);
    const cleanup=()=>{disposed=true;navigation?.dispose();activeDialog?.({restoreFocus:false});activeDialog=null;closeManualCollection?.({restoreFocus:false});container.removeEventListener('click',handleClick);container.removeEventListener('play',handlePlay,true);for(const video of $$('video',container))video.pause();};
    renderCleanups.set(container,cleanup);return cleanup;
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
    let disposed = false, sharing = false, closeManualCopy = null;
    const reelUrls = (product.reelUrls || product.sources?.map(s => s.url) || []).map(url => safeUrl(url)).filter(url => { try {
        return ['www.instagram.com', 'instagram.com'].includes(new URL(url).hostname);
    }
    catch {
        return false;
    } });
    dialog.innerHTML = `<button class="dialog-close" aria-label="Close product">${icon('close')}</button><div class="sf-product-detail"><div class="sf-detail-gallery"><div class="sf-detail-main">${photos.length ? `<img data-gallery-photo src="${escape(assetUrl(photos[0]))}" alt="${escape(galleryPhotoAlt(product, photos, 0))}">` : '<span class="image-unavailable">Image unavailable</span>'}</div>${galleryThumbnails(photos)}${videos.map(v => `<video controls preload="none" playsinline src="${escape(assetUrl(v))}" aria-label="${escape(product.title)} video"></video>`).join('')}</div><div class="sf-detail-copy"><p class="sf-eyebrow">${escape(shop.name)}</p><h1 id="v2-product-title">${escape(product.title)}</h1><p class="sf-detail-price">${escape(price(product))}</p>${product.description ? `<p class="sf-description">${escape(product.description)}</p>` : ''}<dl>${[['Colour', product.colour], ['Fabric', product.fabric], ['Work', product.work], ['Sizes', (product.sizes || []).join(' · ')], ['Availability', product.availability]].filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${escape(v)}</dd></div>`).join('')}</dl>${customerMeasurements(product, { askUrl: measurementContact })}${contact ? `<a class="sf-button full" href="${escape(contact)}" target="_blank" rel="noopener noreferrer" data-detail-whatsapp>Enquire on WhatsApp ${icon('external')}</a>` : '<p class="muted">Contact details will be available soon.</p>'}${preview ? '' : '<div class="form-pair"><button type="button" class="button secondary" data-share-product>Share product</button><button type="button" class="button secondary" data-copy-product>Copy link</button></div><p class="helper" data-share-status role="status" aria-live="polite" hidden></p>'}${reelUrls.map(url => `<a class="sf-original" href="${escape(url)}" target="_blank" rel="noopener noreferrer">View original Instagram post ${icon('external')}</a>`).join('')}<p class="sf-direct-note">A direct conversation with the seller. No checkout required.</p></div></div>`;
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
        const index = Number(b.dataset.photo), gallery = $('.sf-detail-main', dialog);
        if (!photos[index]) return;
        const image = document.createElement('img');
        image.dataset.galleryPhoto = '';
        image.alt = galleryPhotoAlt(product, photos, index);
        gallery.replaceChildren(image);
        enableImageFallback(gallery);
        image.src = assetUrl(photos[index]);
        for (const thumb of $$('[data-photo]', dialog)) {
            thumb.classList.toggle('selected', thumb === b);
            thumb.setAttribute('aria-pressed', String(thumb === b));
        }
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
