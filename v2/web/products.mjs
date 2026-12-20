import { api, shopApi, uploadAsset } from './api.mjs';
import { $, $$, escape, assetUrl, money, icon, mediaTile, emptyState, enableImageFallback, safeUrl, setError, toast, buttonBusy } from './dom.mjs';
import { openDraftMerge, pendingDraftMerge } from './draft-merge.mjs';
import { coverOf } from './storefront.mjs';
import { shareProduct, shareCollection, copyCollection, shareableCollections, showManualCopy } from './sharing.mjs';
import {createUploadBatch} from './upload-batch.mjs';
import { canEditShop, requireShopEdit, readOnlyNotice } from './permissions.mjs';
import { MEASUREMENT_FIELDS, customerMeasurements, measurementEditor, readMeasurementEditor, inferredFitChecks, convertMeasurementValues } from './measurements.mjs';
const PRODUCT_FIELDS = ['title', 'description', 'colour', 'fabric', 'work', 'availability'];
const statusLabel = status => ({ draft: 'Draft', active: 'Ready for website', archived: 'Archived' }[status] || 'Draft');
export async function renderCollection(root, context) {
    const shop = { id: context.shop.id, slug: context.shop.slug }, editable = canEditShop(context);
    const [result, collections] = await Promise.all([shopApi(context.shop, 'products'), shopApi(context.shop, 'collections')]);
    if (!root.isConnected || context.shop?.id !== shop.id) return;
    context.products = result.products || [];
    context.collections = collections.collections || [];
    let filter = 'all', query = '', disposed = false, sharingBusy = false, sharingRequest = null, closeMerge = null, sharingState = 'loading', liveShop = null, closeManualShare = null;
    const liveProducts = new Map(), liveCollections = new Map(), controller = new AbortController();
    const inShop = () => !disposed && root.isConnected && context.shop?.id === shop.id;
    const loadPublication = () => {
        if (sharingRequest)
            return sharingRequest;
        sharingRequest = (async () => {
            try {
                const data = await api('/storefront/' + encodeURIComponent(shop.slug), { signal: controller.signal });
                if (!inShop()) return;
                const snapshot = data.storefront;
                if (snapshot?.shop?.id !== shop.id || snapshot.shop.slug !== shop.slug || !Array.isArray(snapshot.products))
                    throw Error('The published shop changed. Reload before sharing.');
                liveProducts.clear();
                for (const product of snapshot.products)
                    if (typeof product.id === 'string' && typeof product.title === 'string')
                        liveProducts.set(product.id, { id: product.id, title: product.title });
                liveCollections.clear();
                for (const c of shareableCollections(snapshot)) liveCollections.set(c.id, c);
                liveShop = { slug: snapshot.shop.slug };
                sharingState = 'ready';
            }
            catch (error) {
                if (!disposed) {
                    liveProducts.clear();
                    liveCollections.clear();
                    liveShop = null;
                    sharingState = error.status === 404 && error.code === 'shop_not_published' ? 'unpublished' : 'unavailable';
                }
            }
            finally {
                sharingRequest = null;
            }
        })();
        return sharingRequest;
    };
    const sharingControl = product => {
        if (sharingState === 'loading')
            return '<span class="helper">Checking live sharing…</span>';
        if (sharingState === 'unavailable')
            return '<button type="button" class="quiet-link" data-check-product-sharing>Check sharing again</button>';
        const live = liveProducts.get(product.id);
        return live ? `<button type="button" class="quiet-link" data-share-product="${escape(product.id)}" aria-label="Share live version of ${escape(live.title)}" ${sharingBusy ? 'disabled' : ''}>Share live ${icon('external')}</button>` : !editable ? '<span class="helper">Not on the published website</span>' : `<button type="button" class="quiet-link" data-publish-product="${escape(product.id)}">Publish to share ${icon('chevron')}</button>`;
    };
    const drawSharingStatus = () => {
        const node = $('#product-sharing-status', root);
        if (node)
            node.textContent = sharingState === 'loading' ? 'Checking which products are on your live website…' : sharingState === 'unavailable' ? 'Live sharing could not be checked. Try again before sending a product link.' : sharingState === 'unpublished' ? 'Publish your website from Website to create customer product links.' : 'Share live sends the version currently on your website. Your saved draft edits stay private.';
    };
    root.innerHTML = `<div class="page-heading"><div><p class="eyebrow">YOUR COLLECTION</p><h1>A place for every piece.</h1><p class="page-description">Bring your products together. Make the details your own.</p></div>${editable ? `<button class="button primary" id="add-product">${icon('plus')} Add product</button>` : ''}</div>${editable ? '' : readOnlyNotice}<div class="collection-overview"><div><strong>${context.products.filter(p => p.status !== 'archived').length}</strong><span>pieces in your collection</span></div><div><strong>${context.products.filter(p => p.status === 'active').length}</strong><span>ready for your website</span></div><div><strong>${context.collections.length}</strong><span>curated collections</span></div><a class="quiet-link" href="#" id="collection-import-link">${editable ? 'Bring in your Instagram' : 'View saved Instagram content'} ${icon('chevron')}</a></div><div class="collection-toolbar"><div class="tabs" role="group" aria-label="Filter products">${[['all', 'All pieces'], ['draft', 'Drafts'], ['active', 'Ready'], ['archived', 'Archived']].map(([value, label]) => `<button data-filter="${value}" class="${value === 'all' ? 'selected' : ''}">${label}</button>`).join('')}</div><label class="search-field"><span class="visually-hidden">Search products</span><input type="search" id="product-search" placeholder="Find a piece"></label></div><p id="product-sharing-status" class="helper" role="status"></p><button type="button" class="button secondary" id="recover-draft-merge" hidden>Check previous combination</button><div id="collection-grid" class="product-grid"></div><section class="collections-panel panel"><div class="panel-heading"><div><p class="eyebrow">YOUR OWN EDITS</p><h2>Collections</h2><p class="muted">Bring related pieces together on your website.</p></div>${editable ? `<button class="button secondary small" id="add-collection">${icon('plus')} New collection</button>` : ''}</div><div id="collections-list" class="collections-list"></div></section>`;
    const syncRecovery = () => {
        const recovery = $('#recover-draft-merge', root);
        recovery.hidden = !editable || !pendingDraftMerge(context);
    };
    syncRecovery();
    const hasDraftPair = context.products.filter(product => product.status === 'draft').length > 1;
    const draw = () => { const selected = context.products.filter(p => (filter === 'all' ? p.status !== 'archived' : p.status === filter) && (!query || [p.title, p.description, p.colour].join(' ').toLowerCase().includes(query))); const grid = $('#collection-grid', root); grid.innerHTML = selected.map(p => `<article class="product-card"><button type="button" class="product-card-image" ${editable ? 'data-edit-product' : 'data-view-product'}="${escape(p.id)}" aria-label="${editable ? 'Edit' : 'View'} ${escape(p.title)}">${mediaTile(coverOf(p))}<span class="product-status status-${escape(p.status)}">${statusLabel(p.status)}</span></button><div class="product-card-copy"><p class="product-card-type">${escape(p.colour || 'YOUR ORIGINAL CONTENT')}</p><h3><button ${editable ? 'data-edit-product' : 'data-view-product'}="${escape(p.id)}">${escape(p.title)}</button></h3><p>${p.priceOnRequest || p.priceMinor === null ? 'Price on request' : escape(money(p.priceMinor, p.currency))}</p><div class="product-card-foot"><span>${p.media?.filter(m => m.kind === 'photo').length || 0} photos · ${p.media?.filter(m => m.kind === 'video').length || 0} videos</span><button class="quiet-link" ${editable ? 'data-edit-product' : 'data-view-product'}="${escape(p.id)}">${editable ? 'Edit' : 'View details'} ${icon('chevron')}</button></div>${editable ? `<div class="product-card-foot"><button type="button" class="quiet-link" data-edit-measurements="${escape(p.id)}">Edit measurements</button></div>` : ''}${editable && p.status === 'draft' && hasDraftPair ? `<div class="product-card-foot"><button type="button" class="quiet-link" data-merge-draft="${escape(p.id)}">Combine drafts</button></div>` : ''}<div class="product-card-foot">${sharingControl(p)}</div></div></article>`).join('') || emptyState(filter === 'all' ? 'Your first piece starts here.' : 'No pieces here yet.', filter === 'all' ? editable ? 'Upload a few original photos or bring in an Instagram post. You can add the details at your own pace.' : 'Saved products will appear here after an owner or editor adds them.' : 'Try another view or add a new product.', filter === 'all' && editable ? '<button class="button primary" id="empty-add-product">Add your first product</button>' : ''); enableImageFallback(grid); $('#empty-add-product', root)?.addEventListener('click', () => openProductEditor(null, context)); };
    const drawCollections = () => {
        const list = $('#collections-list', root);
        // A seller may have removed the draft while its last publication is still live.
        const rows = new Map(context.collections.map(collection => [collection.id, collection]));
        for (const id of liveCollections.keys()) if (!rows.has(id)) rows.set(id, null);
        list.innerHTML = [...rows].map(([id, draft]) => {
            const live = liveCollections.get(id), collection = draft || live, edit = editable && draft;
            const tag = edit ? 'button' : 'div', title = escape(collection.name);
            const count = collection.productIds.length;
            const label = draft ? `${count} ${count === 1 ? 'piece' : 'pieces'}` : 'On the live website';
            const detail = live && draft && live.name !== draft.name ? ` · Live name: ${escape(live.name)}` : '';
            const sharing = live ? `<div class="seller-collection-sharing"><button type="button" class="quiet-link" data-share-collection="${escape(id)}" aria-label="Share live collection ${escape(live.name)}"${sharingBusy ? ' disabled' : ''}>Share collection</button><button type="button" class="quiet-link" data-copy-collection="${escape(id)}" aria-label="Copy link to ${escape(live.name)}"${sharingBusy ? ' disabled' : ''}>Copy link</button></div>` : '';
            return `<article class="seller-collection-item"><${tag} class="collection-row" ${edit ? `type="button" data-edit-collection="${escape(id)}"` : ''}><span class="collection-monogram">${escape(collection.name.slice(0, 1).toUpperCase())}</span><span><strong>${title}</strong><small>${label}${detail}</small></span>${edit ? icon('chevron') : ''}</${tag}>${sharing}</article>`;
        }).join('') || '<p class="muted">No saved collections yet.</p>';
        if (sharingState === 'unavailable') list.insertAdjacentHTML('beforeend', '<button type="button" class="quiet-link" data-check-product-sharing>Check live collections again</button>');
    };
    const drawSharing = () => {
        draw();
        drawCollections();
        drawSharingStatus();
    };
    drawSharing();
    loadPublication().then(() => { if (inShop()) drawSharing(); });
    $('#add-product', root)?.addEventListener('click', () => openProductEditor(null, context));
    $('#add-collection', root)?.addEventListener('click', () => openCollectionEditor(null, context));
    $('#collection-import-link', root).onclick = e => { e.preventDefault(); context.navigate('imports'); };
    $('#product-search', root).oninput = e => { query = e.target.value.trim().toLowerCase(); draw(); };
    const handleClick = async event => {
        if (event.target.closest('[data-publish-product]')) {
            context.navigate('website');
            return;
        }
        if (event.target.closest('[data-check-product-sharing]')) {
            if (sharingBusy)
                return;
            await loadPublication();
            if (inShop()) drawSharing();
            return;
        }
        const share = event.target.closest('[data-share-product],[data-share-collection],[data-copy-collection]');
        if (share) {
            if (sharingBusy) return;
            const collectionId = share.dataset.shareCollection || share.dataset.copyCollection;
            const id = collectionId || share.dataset.shareProduct, kind = collectionId ? 'collection' : 'product';
            sharingBusy = true;
            drawSharing();
            try {
                // Only the current public snapshot can supply the share title and identity.
                await loadPublication();
                if (!inShop()) return;
                if (sharingState === 'unavailable') {
                    toast(`Could not verify the live ${kind}. Try again when the website is available.`);
                    return;
                }
                const item = collectionId ? liveCollections.get(id) : liveProducts.get(id);
                if (!item || !liveShop) {
                    toast(`This ${kind} is unavailable on the current website.`);
                    return;
                }
                const title = collectionId ? item.name : item.title;
                const send = share.dataset.copyCollection ? copyCollection : collectionId ? shareCollection : shareProduct;
                const result = await send({slug: liveShop.slug, id, title});
                if (!inShop()) return;
                if (result.status === 'copied') toast(`The live ${kind} link is copied.`);
                else if (result.status === 'manual') {
                    closeManualShare?.({restoreFocus: false});
                    closeManualShare = showManualCopy({title, url: result.url, kind});
                }
            }
            catch {
                if (inShop()) toast(`This ${kind} could not be shared. Try again.`);
            }
            finally {
                sharingBusy = false;
                if (inShop()) drawSharing();
            }
            return;
        }
        const mergeTrigger = event.target.closest('[data-merge-draft],#recover-draft-merge');
        if (mergeTrigger && editable && await requireShopEdit(context) && inShop()) {
            if (!document.querySelector('#draft-merge-dialog')) {
                const keep = context.products.find(item => item.id === mergeTrigger.dataset.mergeDraft);
                closeMerge = openDraftMerge(context, keep, syncRecovery);
            }
            return;
        }
        const tab = event.target.closest('[data-filter]');
        if (tab) {
            filter = tab.dataset.filter;
            $$('[data-filter]', root).forEach(b => b.classList.toggle('selected', b === tab));
            draw();
        }
        const details = event.target.closest('[data-view-product]');
        if (details) openProductDetails(context.products.find(item => item.id === details.dataset.viewProduct));
        const p = event.target.closest('[data-edit-product]');
        if (p)
            openProductEditor(context.products.find(item => item.id === p.dataset.editProduct), context);
        const measurements = event.target.closest('[data-edit-measurements]');
        if (measurements)
            openProductEditor(context.products.find(item => item.id === measurements.dataset.editMeasurements), context, { focusMeasurements: true });
        const c = event.target.closest('[data-edit-collection]');
        if (c)
            openCollectionEditor(context.collections.find(item => item.id === c.dataset.editCollection), context);
    };
    root.addEventListener('click', handleClick);
    return () => {
        disposed = true;
        controller.abort();
        root.removeEventListener('click', handleClick);
        closeManualShare?.({ restoreFocus: false });
        closeMerge?.();
    };
}
export async function openProductEditor(product, context, { initialMedia = [], initialTitle = '', focusMeasurements = false, isOriginCurrent = () => true } = {}) {
    const editorShopId = context.shop?.id, editorRoute = location.href;
    const canOpen = () => editorShopId && context.shop?.id === editorShopId && location.href === editorRoute && isOriginCurrent() && !$('#product-editor');
    if (!canOpen() || !await requireShopEdit(context) || !canOpen()) return false;
    const dialog = document.createElement('dialog');
    dialog.className = 'editor-dialog';
    dialog.id = 'product-editor';
    let media = [...new Map((product?.media || initialMedia).map(asset => [asset.id, asset])).values()];
    const uploadOrder = new Map(), removedAt = new Map(), selectedAt = new Map(), photoDescriptions = new Map(media.filter(asset => asset.kind === 'photo').map(asset => [asset.id, typeof asset.altText === 'string' ? asset.altText : '']));
    let galleryRevision = 0, nextUploadIndex = 0;
    const canBeCover = asset => asset.kind === 'photo' && asset.validationStatus === 'ready';
    const needsCoverChoice = product?.coverAssetId === null && media.some(m => m.kind === 'photo');
    let coverAssetId = product ? product.coverAssetId : media.find(canBeCover)?.id || null;
    let uploading = false, saving = false, dirty = false, editorDisposed = false, coverEdited = false;
    const values = { title: product?.title || initialTitle, description: product?.description || '', colour: product?.colour || '', fabric: product?.fabric || '', work: product?.work || '', availability: product?.availability || '', priceMinor: product?.priceMinor ?? null, priceOnRequest: product?.priceOnRequest ?? true, sizes: product?.sizes || [], reelUrls: product?.reelUrls || [] };
    dialog.innerHTML = `<form id="product-editor-form"><header class="dialog-header"><div><p class="eyebrow">${product ? 'EDIT PIECE' : 'ADD A PIECE'}</p><h2>${product ? 'Make the details yours.' : 'Start with the original.'}</h2></div><button type="button" class="icon-button close-editor" aria-label="Close product editor">${icon('close')}</button></header><div class="editor-layout"><section class="editor-media"><div class="panel-heading"><div><h3>Photos & videos</h3><p class="muted">Choose a clear original photo for the cover.</p></div><button type="button" class="quiet-link" id="choose-library">Choose from media</button></div><label class="upload-drop"><input id="product-files" type="file" multiple accept="image/jpeg,image/png,image/webp,video/mp4"><span>${icon('plus')}</span><strong>Add photos or videos</strong><small>JPEG, PNG, WebP up to 8 MB · MP4 up to 25 MB</small></label><div id="product-upload-status" class="upload-batch-results"></div><p id="photo-description-guidance" class="helper">Optional photo descriptions help screen readers describe your garment. Leave blank for a label based on the product name. Up to 250 characters per photo.</p><div id="editor-gallery" class="editor-gallery has-photo-descriptions"></div><label class="field">Original Instagram links <span class="optional">optional</span><textarea name="reelUrls" rows="3" placeholder="One Reel or post link per line">${escape(values.reelUrls.join('\n'))}</textarea><small>Keep original source links alongside your own media.</small></label></section><section class="editor-details"><label class="field">Product name <span class="required">required</span><input name="title" value="${escape(values.title)}" maxlength="180" required placeholder="For example, rose embroidered lehenga"></label><label class="field">Description<textarea name="description" rows="4" maxlength="4000" placeholder="What would you like a customer to know?">${escape(values.description)}</textarea></label><div class="form-pair"><label class="field">Price (₹)<input name="price" type="number" min="0" step="0.01" value="${values.priceMinor === null ? '' : values.priceMinor / 100}" ${values.priceOnRequest ? 'disabled' : ''} placeholder="0.00"></label><label class="switch-field price-request"><input name="priceOnRequest" type="checkbox" ${values.priceOnRequest ? 'checked' : ''}><span>Price on request</span></label></div><label class="field">Sizes<input name="sizes" value="${escape(values.sizes.join(', '))}" placeholder="S, M, L, XL"><small>Separate sizes with commas. Leave unknown details empty.</small></label><div class="form-pair"><label class="field">Colour<input name="colour" value="${escape(values.colour)}" maxlength="120"></label><label class="field">Fabric<input name="fabric" value="${escape(values.fabric)}" maxlength="120"></label></div><label class="field">Work / embellishment<input name="work" value="${escape(values.work)}" maxlength="300" placeholder="Only details you can confirm"></label><label class="field">Availability<input name="availability" value="${escape(values.availability)}" maxlength="120" placeholder="For example, made to order"></label><label class="field">Display order<input name="sortOrder" type="number" min="0" step="1" value="${product?.sortOrder ?? context.products?.length ?? 0}"><small>Smaller numbers appear first in your collection.</small></label>${measurementEditor({ ...product, title: values.title, description: values.description })}<p class="soft-note">These details belong to your product. An Instagram re-import will preserve your corrections.</p></section></div><footer class="dialog-footer"><p id="product-editor-error" class="form-error" role="alert" hidden></p><span class="helper">${product ? statusLabel(product.status) : 'Private until you publish your website.'}</span><div class="action-row">${product ? `<button type="button" class="button ghost" id="archive-product">${product.status === 'archived' ? 'Restore draft' : 'Archive'}</button>` : ''}<button type="submit" class="button secondary" name="action" value="draft">Save draft</button><button type="submit" class="button primary" name="action" value="active">Ready for website ${icon('check')}</button></div></footer></form>`;
    document.body.append(dialog);
    dialog.showModal();
    const form = $('#product-editor-form', dialog);
    let measurementUnit = form.elements.measurementUnit.value, notesEdited = Boolean(product?.measurements?.notes);
    form.elements.measurementUnit.onchange = () => {
        const next = form.elements.measurementUnit.value, status = $('#measurement-unit-status', dialog);
        const original = Object.fromEntries(MEASUREMENT_FIELDS.map(field => {
            const raw = form.elements['measurement_' + field.key].value;
            return [field.key, raw === '' ? null : Number(raw)];
        }));
        let converted;
        try {
            converted = convertMeasurementValues(original, measurementUnit, next);
        }
        catch (error) {
            form.elements.measurementUnit.value = measurementUnit;
            status.textContent = `${error.message} Your original values and unit have been kept. Review the measurements before changing units.`;
            status.hidden = false;
            return;
        }
        for (const field of MEASUREMENT_FIELDS) {
            const input = form.elements['measurement_' + field.key];
            if (original[field.key] !== null && next !== measurementUnit)
                input.value = String(converted[field.key]);
            input.max = String(field.max * (next === 'cm' ? 2.54 : 1));
        }
        for (const label of $$('.measurement-unit-label', dialog))
            label.textContent = '(' + next + ')';
        const changedValues = next !== measurementUnit && Object.values(original).some(value => value !== null);
        measurementUnit = next;
        status.textContent = changedValues ? 'Entered values were converted to ' + (next === 'cm' ? 'centimetres' : 'inches') + ' and rounded to at most 3 decimal places. Please review them before saving.' : '';
        status.hidden = !changedValues;
        dirty = true;
        context.setDirty(true);
    };
    form.elements.measurementNotes.addEventListener('input', () => {
        notesEdited = true;
        form.elements.measurementNotesSource.value = 'seller';
    });
    for (const key of ['title', 'description'])
        form.elements[key].addEventListener('input', () => {
            if (!notesEdited && form.elements.measurementNotesSource.value === 'inferred')
                form.elements.measurementNotes.value = inferredFitChecks({ title: form.elements.title.value, description: form.elements.description.value });
        });
    if (focusMeasurements) {
        $('#product-measurements', dialog).scrollIntoView({ block: 'start', behavior: 'instant' });
        $('#product-measurements-heading', dialog).focus({ preventScroll: true });
    }
    const drawGallery = () => {
        const focused = document.activeElement, focusedId = focused?.dataset?.photoAlt, selection = focusedId ? [focused.selectionStart, focused.selectionEnd] : null;
        let photoNumber = 0;
        $('#editor-gallery', dialog).innerHTML = media.map((asset, index) => {
            if (asset.kind === 'photo' && !photoDescriptions.has(asset.id)) photoDescriptions.set(asset.id, typeof asset.altText === 'string' ? asset.altText : '');
            const description = photoDescriptions.get(asset.id) || '', photoLabel = asset.kind === 'photo' ? ++photoNumber : 0;
            return `<article class="editor-media-card" data-editor-asset="${escape(asset.id)}">${mediaTile(asset)}${asset.validationStatus === 'pending' ? `<span class="processing-badge">${asset.kind === 'video' ? 'Video' : 'Photo'} processing</span>` : ''}<div class="editor-media-controls">${asset.kind === 'photo' ? `<button type="button" class="${asset.id === coverAssetId ? 'selected' : ''}" data-cover="${escape(asset.id)}" ${canBeCover(asset) ? '' : 'disabled'}>${asset.id === coverAssetId ? 'Cover' : 'Make cover'}</button>` : '<span class="helper">Video</span>'}<button type="button" data-move="${index}" data-direction="-1" aria-label="Move media ${index + 1} earlier" ${!index ? 'disabled' : ''}>${icon('arrowUp')}</button><button type="button" data-move="${index}" data-direction="1" aria-label="Move media ${index + 1} later" ${index === media.length - 1 ? 'disabled' : ''}>${icon('arrowDown')}</button><button type="button" data-remove="${index}" aria-label="Remove media ${index + 1}">${icon('close')}</button></div>${asset.kind === 'photo' ? `<label class="field editor-photo-description" for="photo-description-${escape(asset.id)}">Photo ${photoLabel} description <span class="optional">optional</span><textarea id="photo-description-${escape(asset.id)}" data-photo-alt="${escape(asset.id)}" rows="3" maxlength="250" aria-describedby="photo-description-guidance">${escape(description)}</textarea><small data-photo-alt-count aria-hidden="true">${description.length}/250</small></label>` : ''}</article>`;
        }).join('');
        enableImageFallback($('#editor-gallery', dialog));
        const restored = focusedId && $('[data-photo-alt="' + focusedId + '"]', dialog);
        if (restored) { restored.focus({preventScroll:true}); restored.setSelectionRange(...selection); }
    };
    drawGallery();
    const currentEditor = () => !editorDisposed && dialog.isConnected && context.shop?.id === editorShopId && canEditShop(context) && location.href === editorRoute;
    const fileInput = $('#product-files', dialog);
    const syncEditorBusy = () => { fileInput.disabled = uploading || saving; for (const button of $$('button[type=submit],#archive-product', form)) button.disabled = uploading || saving; };
    const batch = createUploadBatch({
        root: $('#product-upload-status', dialog),
        upload: file => uploadAsset({id: editorShopId}, file),
        isCurrent: () => currentEditor() && !saving,
        canUpload: () => requireShopEdit(context),
        onSaved: (asset, index) => {
            if (!currentEditor() || (removedAt.get(asset.id) ?? -1) > (selectedAt.get(index) ?? -1)) return;
            removedAt.delete(asset.id);
            const existing = media.findIndex(item => item.id === asset.id);
            if (existing >= 0) media[existing] = {...media[existing], ...asset};
            else {
                // Insert a recovered file before later selections without reordering
                // any items the seller has already moved or removed.
                const before = media.findIndex(item => uploadOrder.has(item.id) && uploadOrder.get(item.id) > index);
                if (before < 0) media.push(asset); else media.splice(before, 0, asset);
                uploadOrder.set(asset.id, index);
            }
            if (!needsCoverChoice && !coverEdited && !coverAssetId && canBeCover(asset)) coverAssetId = asset.id;
            dirty = true; context.setDirty(true); drawGallery();
        },
        onBusy: busy => {
            uploading = busy;
            syncEditorBusy();
        }
    });
    const disposeUploads = () => { if (editorDisposed) return; editorDisposed = true; batch.dispose?.(); };
    dialog.addEventListener('close', disposeUploads, {once:true});
    const close = () => { if (saving || batch.busy) {
        toast('Please wait for the current upload or save to finish.');
        return;
    } if (dirty && !confirm('You have unsaved product changes. Leave without saving?'))
        return; for (const v of $$('video', dialog))
        v.pause(); disposeUploads(); context.setDirty(false); dialog.close(); dialog.remove(); };
    $('.close-editor', dialog).onclick = close;
    dialog.addEventListener('cancel', e => { e.preventDefault(); close(); });
    form.addEventListener('input', () => { dirty = true; context.setDirty(true); });
    form.addEventListener('change', () => { dirty = true; context.setDirty(true); });
    form.elements.priceOnRequest.onchange = () => { form.elements.price.disabled = form.elements.priceOnRequest.checked; dirty = true; context.setDirty(true); };
    $('#editor-gallery', dialog).addEventListener('input', event => {
        const input = event.target.closest('[data-photo-alt]');
        if (!input || !currentEditor()) return;
        photoDescriptions.set(input.dataset.photoAlt, input.value);
        $('[data-photo-alt-count]', input.closest('label')).textContent = input.value.length + '/250';
    });
    $('#editor-gallery', dialog).onclick = e => { const cover = e.target.closest('[data-cover]'); if (cover) {
        coverAssetId = cover.dataset.cover;
        coverEdited = true;
        dirty = true;
        context.setDirty(true);
        drawGallery();
    } const remove = e.target.closest('[data-remove]'); if (remove) {
        const [index] = [Number(remove.dataset.remove)], removed = media.splice(index, 1)[0];
        removedAt.set(removed.id, ++galleryRevision); uploadOrder.delete(removed.id);
        if (removed.id === coverAssetId) {
            coverEdited = true;
            coverAssetId = needsCoverChoice ? null : media.find(canBeCover)?.id || null;
        }
        dirty = true;
        context.setDirty(true);
        drawGallery();
    } const move = e.target.closest('[data-move]'); if (move) {
        const from = Number(move.dataset.move), to = from + Number(move.dataset.direction);
        if (to >= 0 && to < media.length) {
            [media[from], media[to]] = [media[to], media[from]];
            dirty = true;
            context.setDirty(true);
            drawGallery();
        }
    } };
    fileInput.onchange = () => {
        const files = [...fileInput.files]; fileInput.value = '';
        if (!files.length || uploading || saving || !currentEditor()) return;
        setError($('#product-editor-error', dialog), '');
        for (const file of files) selectedAt.set(nextUploadIndex++, galleryRevision);
        batch.add(files);
    };
    $('#choose-library', dialog).onclick = () => openMediaPicker(context, { selected: media.map(m => m.id), onChoose: assets => { if (!currentEditor()) return; for (const asset of assets) {
            removedAt.delete(asset.id);
            if (!media.some(m => m.id === asset.id)) media.push(asset);
        } if (!needsCoverChoice && !coverEdited && !coverAssetId)
            coverAssetId = media.find(canBeCover)?.id || null; dirty = true; context.setDirty(true); drawGallery(); } });
    const save = async (status, button) => { if (uploading || saving || !currentEditor() || !await requireShopEdit(context) || uploading || saving || !currentEditor())
        return; if (!form.reportValidity())
        return; setError($('#product-editor-error', dialog), ''); saving = true; buttonBusy(button, true); syncEditorBusy(); try {
        const payload = Object.fromEntries(PRODUCT_FIELDS.map(key => [key, form.elements[key].value.trim()]));
        payload.priceOnRequest = form.elements.priceOnRequest.checked;
        payload.priceMinor = payload.priceOnRequest || form.elements.price.value === '' ? null : Math.round(Number(form.elements.price.value) * 100);
        payload.currency = 'INR';
        payload.sizes = form.elements.sizes.value.split(',').map(s => s.trim()).filter(Boolean);
        payload.reelUrls = form.elements.reelUrls.value.split(/\n/).map(s => s.trim()).filter(Boolean);
        payload.status = status;
        payload.sortOrder = Number(form.elements.sortOrder.value) || 0;
        payload.media = media.map((asset, position) => {
            if (asset.kind !== 'photo') return {assetId:asset.id,position};
            const altText = (photoDescriptions.get(asset.id) || '').trim();
            if (altText.length > 250) throw Error('Keep each photo description within 250 characters.');
            return {assetId:asset.id,position,altText};
        });
        payload.coverAssetId = coverAssetId;
        payload.measurements = readMeasurementEditor(form);
        if (product)
            payload.expectedVersion = product.version;
        await shopApi({id: editorShopId}, product ? 'products/' + product.id : 'products', { method: product ? 'PATCH' : 'POST', data: payload });
        if (!dialog.isConnected || context.shop?.id !== editorShopId) return;
        dirty = false;
        disposeUploads();
        context.setDirty(false);
        dialog.close();
        dialog.remove();
        toast(status === 'active' ? 'Piece saved and ready for your next website publish.' : 'Your draft is saved.');
        await context.refresh();
    }
    catch (error) {
        setError($('#product-editor-error', dialog), error);
    }
    finally {
        saving = false;
        buttonBusy(button, false);
        if (dialog.isConnected) syncEditorBusy();
    } };
    form.onsubmit = e => { e.preventDefault(); save(e.submitter?.value || 'draft', e.submitter); };
    $('#archive-product', dialog)?.addEventListener('click', e => save(product.status === 'archived' ? 'draft' : 'archived', e.currentTarget));
    return true;
}
export async function openMediaPicker(context, { selected = [], onChoose, single = false, kind } = {}) { const selectedShopId = context.shop?.id, originDialog = document.activeElement?.closest('dialog'); if (!await requireShopEdit(context)) return; const data = await shopApi({id: selectedShopId}, 'assets'); if (context.shop?.id !== selectedShopId || !canEditShop(context) || (originDialog && !originDialog.isConnected)) return; const assets = (data.assets || []).filter(a => !kind || a.kind === kind), chosen = new Set(single ? [] : selected); const dialog = document.createElement('dialog'); dialog.className = 'media-picker'; dialog.innerHTML = `<header class="dialog-header"><div><p class="eyebrow">YOUR ORIGINALS</p><h2>Choose ${single ? 'an image' : 'media'}.</h2></div><button class="icon-button" aria-label="Close media picker">${icon('close')}</button></header><div class="media-picker-grid">${assets.map(a => `<label class="picker-tile">${mediaTile(a)}<input type="${single ? 'radio' : 'checkbox'}" name="pick" value="${escape(a.id)}" ${chosen.has(a.id) ? 'checked' : ''}><span>${a.kind === 'video' ? 'Video' : 'Photo'}${a.validationStatus === 'pending' ? ' · processing' : ''}</span></label>`).join('') || emptyState('Your media library is empty.', 'Upload an original photo or video first.')}</div><footer class="dialog-footer"><span class="helper">Original files stay saved when you remove them from a product.</span><button class="button primary" id="choose-media-done">Use selected</button></footer>`; document.body.append(dialog); dialog.showModal(); const close = () => { dialog.close(); dialog.remove(); }; $('.dialog-header button', dialog).onclick = close; dialog.oncancel = e => { e.preventDefault(); close(); }; $('#choose-media-done', dialog).onclick = async () => { if (!await requireShopEdit(context)) return; const ids = $$('input:checked', dialog).map(i => i.value); onChoose(assets.filter(a => ids.includes(a.id))); close(); }; enableImageFallback(dialog); }
async function openCollectionEditor(collection, context) { if (!await requireShopEdit(context)) return; const dialog = document.createElement('dialog'); dialog.className = 'small-dialog'; dialog.innerHTML = `<form><header class="dialog-header"><div><p class="eyebrow">CURATE YOUR COLLECTION</p><h2>${collection ? 'Edit collection' : 'Bring pieces together.'}</h2></div><button class="icon-button" type="button" aria-label="Close collection editor">${icon('close')}</button></header><div class="dialog-body"><label class="field">Collection name<input name="name" required maxlength="100" value="${escape(collection?.name || '')}" placeholder="The festive edit"></label><label class="field">Collection address<input name="slug" required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value="${escape(collection?.slug || '')}" placeholder="festive-edit"></label><label class="field">Order<input name="sortOrder" type="number" min="0" value="${collection?.sortOrder ?? context.collections.length}"></label><div class="product-checklist">${context.products.filter(p => p.status !== 'archived').map(p => `<label><input type="checkbox" name="products" value="${escape(p.id)}" ${collection?.productIds?.includes(p.id) ? 'checked' : ''}><span>${escape(p.title)}</span></label>`).join('') || '<p class="muted">Add products to your collection after you create them.</p>'}</div><p class="form-error" role="alert" hidden></p></div><footer class="dialog-footer">${collection ? '<button type="button" class="button ghost" id="delete-collection">Remove collection</button>' : ''}<button class="button primary" type="submit">Save collection</button></footer></form>`; document.body.append(dialog); dialog.showModal(); let collectionBusy = false; const form = $('form', dialog), close = () => { dialog.close(); dialog.remove(); }; $('.dialog-header button', dialog).onclick = close; form.elements.name.oninput = () => { if (!collection)
    form.elements.slug.value = form.elements.name.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }; form.onsubmit = async (e) => { e.preventDefault(); if (collectionBusy || !await requireShopEdit(context) || collectionBusy || !dialog.isConnected) return; collectionBusy = true; const button = $('button[type=submit]', form); buttonBusy(button, true); try {
    await shopApi(context.shop, collection ? 'collections/' + collection.id : 'collections', { method: collection ? 'PATCH' : 'POST', data: { name: form.elements.name.value.trim(), slug: form.elements.slug.value.trim(), sortOrder: Number(form.elements.sortOrder.value) || 0, coverAssetId: collection?.coverAssetId || null, productIds: $$('input[name=products]:checked', form).map(i => i.value), ...(collection ? { expectedVersion: collection.version } : {}) } });
    close();
    toast('Collection saved.');
    context.refresh();
}
catch (error) {
    setError($('.form-error', form), error);
}
finally {
    collectionBusy = false; buttonBusy(button, false);
} }; $('#delete-collection', dialog)?.addEventListener('click', async () => { if (collectionBusy || !await requireShopEdit(context) || collectionBusy || !dialog.isConnected) return; if (!confirm('Remove this collection? Your products will stay saved.'))
    return;
    collectionBusy = true;
    const button = $('#delete-collection', dialog);
    buttonBusy(button, true, 'Removing…');
    try {
        await shopApi(context.shop, 'collections/' + collection.id, {method:'DELETE', data:{expectedVersion:collection.version}});
        close();
        context.refresh();
    } catch (error) {
        setError($('.form-error', form), error);
    } finally {
        collectionBusy = false;
        buttonBusy(button, false);
    }
}); }

/** Saved draft facts for read-only collaborators; this dialog has no editor controls. */
export function openProductDetails(product) {
    if (!product) return;
    const previous = document.activeElement, dialog = document.createElement('dialog');
    dialog.className = 'editor-dialog product-details-dialog';
    dialog.id = 'product-details';
    const facts = [['Status', statusLabel(product.status)], ['Price', product.priceOnRequest || product.priceMinor === null ? 'Price on request' : money(product.priceMinor, product.currency)], ['Sizes', product.sizes?.join(', ')], ['Colour', product.colour], ['Fabric', product.fabric], ['Work / embellishment', product.work], ['Availability', product.availability], ['Display order', product.sortOrder ?? 0]];
    const photoCount = (product.media || []).filter(asset => asset.kind === 'photo').length;
    let photoNumber = 0;
    const gallery = (product.media || []).map(asset => {
        const description = asset.kind === 'photo' && typeof asset.altText === 'string' ? asset.altText.trim() : '', photoLabel = asset.kind === 'photo' ? `${product.title} · photo ${++photoNumber} of ${photoCount}` : '';
        const visual = asset.kind === 'video' && assetUrl(asset) ? `<video controls playsinline preload="metadata" src="${escape(assetUrl(asset))}" aria-label="Saved product video"></video>` : asset.kind === 'photo' && assetUrl(asset) ? `<div class="media-visual"><img src="${escape(assetUrl(asset))}" alt="${escape(description || photoLabel)}" loading="lazy"></div>` : mediaTile(asset);
        return `<article class="editor-media-card">${visual}<p class="helper">${asset.id === product.coverAssetId ? 'Cover photo' : asset.kind === 'video' ? 'Video' : 'Photo'} · ${escape(asset.validationStatus || 'ready')}</p>${asset.kind === 'photo' ? `<p class="helper saved-photo-description" data-saved-photo-description>${escape(description || 'No custom photo description saved.')}</p>` : ''}</article>`;
    }).join('') || '<p class="muted">No media saved.</p>';
    dialog.innerHTML = `<header class="dialog-header"><div><p class="eyebrow">SAVED PRODUCT · READ-ONLY</p><h2>${escape(product.title)}</h2></div><button class="icon-button" type="button" aria-label="Close product details">${icon('close')}</button></header><div class="editor-layout"><section class="editor-media"><h3>Photos & videos</h3><div class="editor-gallery">${gallery}</div>${(product.reelUrls || []).map(url => safeUrl(url) ? `<p><a class="quiet-link" href="${escape(safeUrl(url))}" target="_blank" rel="noopener noreferrer">Original Instagram post ${icon('external')}</a></p>` : '').join('')}</section><section class="editor-details"><h3>Product details</h3><p class="product-description">${escape(product.description || 'No description saved.')}</p><dl class="saved-facts">${facts.map(([label, value]) => `<div><dt>${escape(label)}</dt><dd>${escape(value === '' || value === null || value === undefined ? 'Not provided' : value)}</dd></div>`).join('')}</dl>${customerMeasurements(product)}</section></div>`;
    document.body.append(dialog); dialog.showModal(); enableImageFallback(dialog);
    const close = () => { for (const video of $$('video', dialog)) video.pause(); dialog.close(); dialog.remove(); if (previous?.isConnected) previous.focus(); };
    $('.dialog-header button', dialog).onclick = close;
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
}
