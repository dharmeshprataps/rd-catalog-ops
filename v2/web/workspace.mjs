import {SHOP_ADDRESS_MIN,SHOP_ADDRESS_MAX,SHOP_ADDRESS_PATTERN} from '../shared/shop-address.mjs';
import { shopApi, uploadAsset } from './api.mjs';
import { $, $$, escape, icon, assetUrl, mediaTile, emptyState, enableImageFallback, setError, toast, buttonBusy, safeUrl } from './dom.mjs';
import { canEditShop, requireShopEdit, readOnlyNotice } from './permissions.mjs';
import { openProductEditor, openProductDetails } from './products.mjs';
import { openSourceAttachment } from './source-attachment.mjs';
import { openSourceCorrection } from './source-correction.mjs';
import { openSourcePhoto } from './source-photo.mjs';
import { openSourceDress, hasPendingSourceDress } from './source-dress.mjs';
import { createUploadBatch } from './upload-batch.mjs';
import { createMediaSelection, mediaSelectionIssue, selectableMedia } from './media-selection.mjs';
const importsPageState = new WeakMap();
export async function renderMedia(root, context) {
    const selectedShopId = context.shop.id, assetsPath = 'assets?includeUsage=1', data = await shopApi(context.shop, assetsPath);
    if (!root.isConnected || context.shop?.id !== selectedShopId) return;
    const editable = canEditShop(context), selection = createMediaSelection();
    context.assets = data.assets || [];
    let filter = 'all', usageFilter = 'all', timer, stopped = false, assetRevision = 0, batch = null, opening = false, handoffSequence = 0, inspecting = false, inspectSequence = 0, refreshingUsage = false, needsUsageRefresh = false, assetsRequest = null, queuedAssetsRefresh = null;
    let selectionError = '', selectionMessage = '', stickyUsageReason = false;
    root.innerHTML = `<div class="page-heading"><div><p class="eyebrow">YOUR MEDIA LIBRARY</p><h1>Keep the originals close.</h1><p class="page-description">Photos and videos, ready for the next piece or a fresh look.</p></div>${editable ? `<label class="button primary upload-button">${icon('plus')} Upload media<input type="file" id="library-files" multiple accept="image/jpeg,image/png,image/webp,video/mp4"></label>` : ''}</div>${editable ? '' : readOnlyNotice}<div class="panel media-upload-note"><span>${icon('image')}</span><p>Your original photos stay intact. Videos become playable after they finish processing. ${editable ? 'If processing stops, upload the same original video to retry, or choose a different original file.' : 'An owner or editor can upload files and resume stopped processing.'}</p><small>Photos up to 8 MB · MP4 videos up to 25 MB</small></div><section id="library-upload-batch" aria-label="Upload outcomes"></section><p id="library-error" class="form-error" role="alert" hidden></p><div class="media-library-controls${editable ? ' has-selection' : ''}">${editable ? `<section id="media-selection-bar" class="media-selection-bar" aria-label="Create one product from saved media"><div class="media-selection-copy"><strong id="media-selection-summary" role="status">No files selected</strong><p class="helper">Select files in the order you want them to appear. Up to 24 photos and 12 videos. You can choose the cover and change the order in the editor.</p><p id="media-selection-message" class="helper" role="status"></p><p id="media-selection-error" class="form-error" role="alert" hidden></p></div><div class="media-selection-actions"><button type="button" class="button primary" id="media-create-selected" disabled>Use selected in a new product</button><button type="button" class="button secondary" id="media-cancel-selection" disabled>Cancel selection</button></div></section>` : ''}<div class="collection-toolbar"><div class="tabs" role="group" aria-label="Filter media"><button class="selected" data-media-filter="all">All media</button><button data-media-filter="photo">Photos</button><button data-media-filter="video">Videos</button></div><span class="helper" id="media-count"></span></div><div class="media-usage-toolbar"><label for="media-usage-filter" class="visually-hidden">Filter by current product usage</label><select id="media-usage-filter"><option value="all">All product usage</option><option value="used">In current products</option><option value="unused">No current product</option><option value="unknown">Usage unknown</option></select><button type="button" class="quiet-link" id="refresh-media-usage">Refresh usage</button></div><p id="media-usage-summary" class="helper" role="status"></p><p id="media-usage-error" class="form-error" role="alert" hidden></p></div><p class="helper media-usage-note">Usage covers current product galleries, excluding branding, archived products and older publications.</p><div id="media-library-grid" class="media-library-grid"></div>`;
    const grid = $('#media-library-grid', root), fileInput = $('#library-files', root);
    const isMounted = () => !stopped && root.isConnected && context.shop?.id === selectedShopId && grid.isConnected && root.contains(grid);
    const writable = () => isMounted() && editable && canEditShop(context);
    const usageOf = asset => {
        if (!Array.isArray(asset?.productUsage)) return null;
        if (asset.productUsage.some(product => !product || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(product.id || '') || typeof product.title !== 'string' || !['draft','active','archived'].includes(product.status))) return null;
        return [...new Map(asset.productUsage.filter(product => product.status !== 'archived').map(product => [product.id,product])).values()];
    };
    const usageState = asset => { const usage = usageOf(asset); return usage === null ? 'unknown' : usage.length ? 'used' : 'unused'; };
    const productUsageButton = (assetId,product) => `<li><button type="button" class="media-usage-product" data-media-product="${escape(product.id)}" data-media-asset="${escape(assetId)}"><span>${escape(product.title)}</span><small>${product.status === 'active' ? 'Ready for website' : 'Draft'}</small></button></li>`;
    const usageMarkup = asset => {
        const usage = usageOf(asset), state = usageState(asset);
        return `<div class="media-product-usage" data-media-usage="${escape(asset.id)}" data-usage-state="${state}">${state === 'unknown' ? '<p class="helper">Usage unknown</p>' : state === 'unused' ? '<p class="helper">No current product</p>' : usage.length === 1 ? `<p class="helper">In a current product</p><ul>${productUsageButton(asset.id,usage[0])}</ul>` : `<details class="media-usage-products"><summary>View ${usage.length} current products</summary><ul data-usage-links></ul></details>`}</div>`;
    };
    const populateUsage = details => {
        const list = $('[data-usage-links]',details);
        if (!list) return;
        if (!details.open) { list.replaceChildren(); delete list.dataset.loaded; return; }
        if (list.dataset.loaded) return;
        const id = details.closest('[data-media-usage]')?.dataset.mediaUsage, asset = context.assets.find(item=>item.id===id), usage = usageOf(asset);
        list.innerHTML = (usage || []).map(product=>productUsageButton(id,product)).join('');
        list.dataset.loaded = 'true';
    };
    const syncSelection = () => {
        if (!isMounted()) return;
        const canEdit = writable(), selected = selection.resolve(context.assets), selectedIds = selection.ids;
        const lookup = new Map(context.assets.map(asset => [asset.id, asset]));
        // Tapping a checkbox must not recreate images or reset a playing video.
        for (const input of $$('[data-select-media]', grid)) {
            const id = input.dataset.selectMedia, order = selectedIds.indexOf(id) + 1, card = input.closest('[data-library-asset]');
            input.checked = Boolean(order);
            input.disabled = !canEdit || !selectableMedia(lookup.get(id)) || opening || inspecting;
            input.setAttribute('aria-label', `Select ${input.dataset.mediaLabel} for a new product${order ? ', selected ' + order : ''}`);
            card.classList.toggle('is-selected', Boolean(order));
            let badge = card.querySelector('[data-media-selection-order]');
            if (order) {
                if (!badge) {
                    badge = document.createElement('span'); badge.className = 'media-selection-order';
                    badge.dataset.mediaSelectionOrder = id; badge.setAttribute('aria-hidden', 'true');
                    input.parentElement.append(badge);
                }
                badge.textContent = String(order);
            } else badge?.remove();
        }
        for (const button of $$('[data-create-media]', grid)) button.disabled = !canEdit || !selectableMedia(lookup.get(button.dataset.createMedia)) || opening || inspecting || Boolean(batch?.busy);
        for (const button of $$('[data-media-product]', grid)) button.disabled = opening || inspecting || refreshingUsage || Boolean(batch?.busy);
        $('#refresh-media-usage', root).disabled = refreshingUsage || opening || inspecting || Boolean(batch?.busy);
        $('#refresh-media-usage', root).textContent = refreshingUsage ? 'Checking…' : 'Refresh usage';
        const bar = $('#media-selection-bar', root);
        if (bar) {
            bar.hidden = !canEdit;
            const photos = selected.media.filter(asset => asset.kind === 'photo').length, videos = selected.media.length - photos;
            $('#media-selection-summary', root).textContent = selectedIds.length ? `${selectedIds.length} selected · ${photos} ${photos === 1 ? 'photo' : 'photos'} · ${videos} ${videos === 1 ? 'video' : 'videos'}` : 'No files selected';
            $('#media-selection-message', root).textContent = opening ? 'Checking your selected originals…' : selectionMessage;
            setError($('#media-selection-error', root), selectionError);
            $('#media-create-selected', root).disabled = !canEdit || opening || inspecting || Boolean(batch?.busy) || Boolean(selected.issue);
            $('#media-cancel-selection', root).disabled = !selectedIds.length && !opening;
        }
        if (fileInput) fileInput.disabled = !canEdit || opening || inspecting || Boolean(batch?.busy);
    };
    const draw = () => {
        if (!isMounted()) return;
        const canEdit = writable(), selectedIds = selection.ids;
        const kindList = context.assets.map((asset, index) => ({asset, index})).filter(({asset}) => filter === 'all' || asset.kind === filter);
        const counts = {used:0,unused:0,unknown:0}; for (const {asset} of kindList) counts[usageState(asset)]++;
        const list = kindList.filter(({asset}) => usageFilter === 'all' || usageState(asset) === usageFilter);
        $('#media-usage-summary', root).textContent = counts.unknown === kindList.length && counts.unknown ? `${counts.unknown} files with usage unknown. Refresh to check.` : `${counts.unknown ? 'Known: ' : ''}${counts.used} in current products · ${counts.unused} no current product${counts.unknown ? ` · ${counts.unknown} usage unknown` : ''}`;
        const focusedId = document.activeElement?.matches('[data-select-media]') ? document.activeElement.dataset.selectMedia : null;
        const expandedUsage = new Set($$('.media-usage-products[open]', grid).map(details => details.closest('[data-library-asset]')?.dataset.libraryAsset));
        $('#media-count', root).textContent = `${list.length} saved ${list.length === 1 ? 'file' : 'files'}`;
        grid.innerHTML = list.map(({asset: a, index}) => {
            const order = selectedIds.indexOf(a.id) + 1, eligible = selectableMedia(a), label = `${a.kind === 'video' ? 'video' : 'photo'} ${index + 1}`;
            return `<article class="library-card${order ? ' is-selected' : ''}" data-library-asset="${escape(a.id)}">${canEdit ? `<label class="media-selection-control"><input type="checkbox" data-select-media="${escape(a.id)}" data-media-label="${label}" aria-label="Select ${label} for a new product${order ? ', selected ' + order : ''}" ${order ? 'checked' : ''} ${!eligible || opening ? 'disabled' : ''}><span>Select ${label}</span>${order ? `<span class="media-selection-order" data-media-selection-order="${escape(a.id)}" aria-hidden="true">${order}</span>` : ''}</label>` : ''}${!canEdit && a.kind === 'video' && assetUrl(a) ? `<video controls playsinline preload="metadata" src="${escape(assetUrl(a))}" aria-label="Saved library video"></video>` : mediaTile(a)}<div><p><strong>${a.kind === 'video' ? 'Video' : 'Photo'}</strong><span class="status-dot ${a.validationStatus === 'ready' ? 'ready' : ''}"></span>${a.validationStatus === 'pending' ? 'Processing' : a.validationStatus === 'rejected' ? (a.kind === 'video' ? 'Processing stopped' : 'Needs replacement') : 'Ready'}</p><small>${(a.byteSize / 1024 / 1024).toFixed(1)} MB${a.width && a.height ? ' · ' + a.width + ' × ' + a.height : ''}</small>${canEdit ? `<button type="button" class="quiet-link" data-create-media="${escape(a.id)}" ${!eligible || opening || batch?.busy ? 'disabled' : ''}>Use in a product ${icon('chevron')}</button>${!eligible ? '<p class="helper">Choose a usable original before adding it to a product.</p>' : ''}` : ''}${usageMarkup(a)}</div></article>`;
        }).join('') || (context.assets.length ? emptyState('No files match these filters.', 'Choose another media type or product-usage filter.') : emptyState('Your originals will live here.', 'Upload photos or videos from your phone. You can use a file in more than one product.'));
        enableImageFallback(grid);
        for (const details of $$('.media-usage-products', grid)) if (expandedUsage.has(details.closest('[data-library-asset]')?.dataset.libraryAsset)) { details.open = true; populateUsage(details); }
        if (focusedId) grid.querySelector(`[data-select-media="${focusedId}"]`)?.focus();
        syncSelection();
    };
    const refreshAssets = ({afterCurrent = false} = {}) => {
        if (!isMounted()) return Promise.resolve(false);
        if (batch?.busy || opening || inspecting) { needsUsageRefresh = true; return Promise.resolve(false); }
        if (assetsRequest) {
            if (!afterCurrent) return assetsRequest;
            if (!queuedAssetsRefresh) queuedAssetsRefresh = assetsRequest.then(() => { queuedAssetsRefresh = null; return refreshAssets(); });
            return queuedAssetsRefresh;
        }
        const revision = assetRevision;
        refreshingUsage = true; syncSelection();
        assetsRequest = (async () => {
            try {
                const fresh = await shopApi({id:selectedShopId}, assetsPath);
                if (!isMounted() || revision !== assetRevision || batch?.busy || opening || inspecting) return false;
                context.assets = fresh.assets || []; assetRevision++;
                const removed = selection.reconcile(context.assets);
                if (removed) selectionError = `${removed} selected ${removed === 1 ? 'file is' : 'files are'} no longer available. Review the remaining selection before continuing.`;
                if (!stickyUsageReason) setError($('#media-usage-error',root),''); draw();
                return true;
            } catch (error) {
                if (isMounted() && revision === assetRevision) {
                    if (!stickyUsageReason) setError($('#media-usage-error',root),'Usage could not be refreshed. Unknown files remain unclassified. Try Refresh usage.');
                    if ([403,404].includes(error.status)) await context.refreshShop().catch(()=>{});
                }
                return false;
            } finally { refreshingUsage = false; if (isMounted()) syncSelection(); }
        })().finally(() => { assetsRequest = null; });
        return assetsRequest;
    };
    const inspectUsage = async (assetId,productId) => {
        if (!isMounted() || opening || inspecting || batch?.busy || refreshingUsage) return;
        const token = ++inspectSequence, role = context.shop.membershipRole;
        const origin = () => isMounted() && token === inspectSequence && context.shop?.membershipRole === role;
        const verifyShop = async () => {
            if (!await context.refreshShop()) return false;
            if (!origin()) {
                if (isMounted() && token === inspectSequence && context.shop?.membershipRole !== role) await context.refresh();
                return false;
            }
            return true;
        };
        let refreshAfter = false;
        inspecting = true; stickyUsageReason = false; setError($('#media-usage-error',root),''); syncSelection();
        try {
            if (!await verifyShop()) return;
            const fresh = await shopApi({id:selectedShopId},assetsPath);
            if (!origin()) return;
            context.assets = fresh.assets || []; assetRevision++;
            selection.reconcile(context.assets); draw();
            const asset = context.assets.find(item=>item.id===assetId), usage = usageOf(asset);
            if (!asset || usage === null || !usage.some(product=>product.id===productId)) {
                refreshAfter = true;
                throw Error('This file’s current product association could not be verified. Refresh usage and try again.');
            }
            const result = await shopApi({id:selectedShopId},'products/'+encodeURIComponent(productId));
            if (!origin()) return;
            if (result.product?.id !== productId || !['draft','active'].includes(result.product.status) || !result.product.media?.some(item=>item.id===assetId)) {
                refreshAfter = true;
                throw Error('This file is no longer in that current product. Refresh usage to review its associations.');
            }
            if (!await verifyShop()) return;
            if (canEditShop(context)) await openProductEditor(result.product,context,{isOriginCurrent:origin});
            else openProductDetails(result.product);
            if (!origin()) return;
            const dialog = $('#product-editor') || $('#product-details');
            dialog?.addEventListener('close',()=>{if(origin())$(`[data-media-product="${productId}"][data-media-asset="${assetId}"]`,grid)?.focus({preventScroll:true});},{once:true});
        } catch (error) {
            if (origin()) {
                stickyUsageReason = true; setError($('#media-usage-error',root),error);
                if ([403,404].includes(error.status)) await context.refreshShop().catch(()=>{});
            }
        } finally {
            if (token === inspectSequence) {
                inspecting = false; if (isMounted()) syncSelection();
                if ((refreshAfter || needsUsageRefresh) && isMounted()) { needsUsageRefresh = false; void refreshAssets({afterCurrent:true}); }
            }
        }
    };
    const handoff = async (ids, {clearSelection = false} = {}) => {
        if (!writable() || opening || inspecting || batch?.busy || !ids.length) return;
        const token = ++handoffSequence;
        const isOriginCurrent = () => writable() && token === handoffSequence;
        opening = true; selectionError = ''; selectionMessage = ''; stickyUsageReason = false; setError($('#media-usage-error',root),''); syncSelection();
        try {
            const fresh = await shopApi({id: selectedShopId}, assetsPath);
            if (!isOriginCurrent()) return;
            context.assets = fresh.assets || [];
            assetRevision++; setError($('#media-usage-error',root),'');
            const lookup = new Map(context.assets.map(asset => [asset.id, asset]));
            const media = ids.map(id => lookup.get(id));
            if (media.some(asset => !selectableMedia(asset))) {
                selection.reconcile(context.assets);
                selectionError = 'A selected file is no longer available. Review the remaining selection, then choose Use selected again.';
                return;
            }
            const issue = mediaSelectionIssue(media);
            if (issue) { selectionError = issue; return; }
            const opened = await openProductEditor(null, context, {initialMedia: media, isOriginCurrent});
            if (opened === true && isOriginCurrent()) {
                if (clearSelection) selection.clear();
                selectionMessage = '';
            }
        } catch (error) {
            if (isOriginCurrent()) selectionError = error.message || 'Your originals could not be checked. Try again before starting a product.';
        } finally {
            if (token === handoffSequence) { opening = false; draw(); if (needsUsageRefresh && isMounted()) { needsUsageRefresh = false; void refreshAssets({afterCurrent:true}); } }
        }
    };
    const onClick = event => {
        if (!isMounted()) return;
        if (event.target.closest('#refresh-media-usage')) { stickyUsageReason = false; void refreshAssets({afterCurrent:true}); return; }
        const product = event.target.closest('[data-media-product]');
        if (product && !product.disabled) { void inspectUsage(product.dataset.mediaAsset, product.dataset.mediaProduct); return; }
        const tab = event.target.closest('[data-media-filter]');
        if (tab) {
            inspectSequence++; inspecting = false; stickyUsageReason = false; setError($('#media-usage-error',root),'');
            filter = tab.dataset.mediaFilter;
            $$('[data-media-filter]', root).forEach(item => item.classList.toggle('selected', item === tab));
            draw();
        }
        if (event.target.closest('#media-cancel-selection')) {
            handoffSequence++;
            opening = false;
            selection.clear(); selectionError = ''; stickyUsageReason = false; setError($('#media-usage-error',root),''); selectionMessage = 'Selection cleared. Your files and products are unchanged.';
            syncSelection();
        }
        if (event.target.closest('#media-create-selected')) void handoff(selection.ids, {clearSelection: true});
        const create = event.target.closest('[data-create-media]');
        if (create && !create.disabled) void handoff([create.dataset.createMedia]);
    };
    const onChange = event => {
        if (event.target.id === 'media-usage-filter') { inspectSequence++; inspecting = false; stickyUsageReason = false; setError($('#media-usage-error',root),''); usageFilter = ['all','used','unused','unknown'].includes(event.target.value) ? event.target.value : 'all'; draw(); return; }
        const input = event.target.closest('[data-select-media]');
        if (!input || !writable()) return;
        if (opening || inspecting) { syncSelection(); return; }
        const asset = context.assets.find(value => value.id === input.dataset.selectMedia);
        if (!asset || input.checked === selection.has(asset.id)) return;
        selectionError = selection.toggle(asset, context.assets);
        stickyUsageReason = false; setError($('#media-usage-error',root),''); selectionMessage = '';
        handoffSequence++;
        syncSelection();
    };
    const onUsageToggle = event => { if (isMounted() && event.target.matches('.media-usage-products')) { populateUsage(event.target); syncSelection(); } };
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    root.addEventListener('toggle', onUsageToggle,true);
    if (fileInput) {
        batch = createUploadBatch({
            root: $('#library-upload-batch', root),
            upload: file => uploadAsset({id: selectedShopId}, file),
            isCurrent: writable,
            canUpload: () => requireShopEdit(context),
            onSaved: asset => {
                if (!isMounted()) return;
                const savedIndex = context.assets.findIndex(a => a.id === asset.id);
                const saved = {...(savedIndex < 0 ? {} : context.assets[savedIndex]),...asset};
                delete saved.productUsage;
                if (savedIndex < 0) context.assets.unshift(saved);
                else context.assets[savedIndex] = saved;
                assetRevision++; needsUsageRefresh = true;
                draw();
            },
            onBusy: busy => { syncSelection(); if (!busy && needsUsageRefresh) { needsUsageRefresh = false; void refreshAssets({afterCurrent:true}); } },
        });
        fileInput.onchange = async () => {
            const files = [...fileInput.files];
            if (!files.length || fileInput.disabled || batch.busy || opening || inspecting || !isMounted()) return;
            fileInput.value = '';
            setError($('#library-error', root), ''); stickyUsageReason = false; setError($('#media-usage-error',root),'');
            try { await batch.add(files); }
            catch (error) { if (isMounted()) setError($('#library-error', root), error); }
        };
    }
    draw();
    const poll = async () => {
        if (stopped) return;
        if (!batch?.busy && !opening && !inspecting && context.assets.some(asset => asset.validationStatus === 'pending')) await refreshAssets();
        if (!stopped) timer = setTimeout(poll,8000);
    };
    timer = setTimeout(poll, 8000);
    return () => {
        stopped = true; handoffSequence++; inspectSequence++; selection.clear(); clearTimeout(timer); batch?.dispose();
        root.removeEventListener('click', onClick); root.removeEventListener('change', onChange); root.removeEventListener('toggle',onUsageToggle,true);
        if (fileInput) fileInput.onchange = null;
        for (const video of $$('video', root)) video.pause();
    };
}
export async function renderImports(root, context) {
    const editable = canEditShop(context), selectedShopId = context.shop.id, selectedAccountId = context.accountId;
    const PAGE_SIZE = 25;
    let pageState = importsPageState.get(context);
    if (!pageState || pageState.accountId !== selectedAccountId || pageState.shopId !== selectedShopId) { pageState = {accountId:selectedAccountId,shopId:selectedShopId,cursors:[null],index:0,filter:'all'}; importsPageState.set(context,pageState); }
    const current = () => !stopped && root.isConnected && sourceCardsHost?.isConnected && $('#source-cards',root) === sourceCardsHost && context.shop?.id === selectedShopId && context.accountId === selectedAccountId;
    const sourcesPath = (cursor = pageState.cursors[pageState.index], filter = pageState.filter) => { const query = new URLSearchParams({limit:String(PAGE_SIZE)}); if (filter === 'unlinked') query.set('link','unlinked'); if (cursor) query.set('cursor',cursor); return 'sources?' + query; };
    let pageInfo = {hasMore:false,nextCursor:null}, hasSourcePage = false, cursorProblem = false, lastPageRequest = null, pendingPage = null, pageIntent = 0;
    let jobs = [], worker = {}, sources = [], summary = { captured: 0, photos: 0, videos: 0, usable: 0 }, timer, stopped = false, loading = false;
    let loadPromise = null, queuedRefresh = null;
    const pendingJobs = new Set(), pendingSources = new Set(); let startingImport = false;
    let closeAttachment = null, closeCorrection = null, closePhoto = null, closeDress = null;
    root.innerHTML = `<div class="page-heading"><div><p class="eyebrow">INSTAGRAM TO YOUR WEBSITE</p><h1>Start with what you have.</h1><p class="page-description">Bring your existing posts together. Keep the original media and make each product yours.</p></div></div>${editable ? '' : readOnlyNotice}<div class="import-layout"><section class="panel"><p class="eyebrow">YOUR PROFILE</p><h2>${editable ? 'Bring in a collection.' : 'Saved import information'}</h2>${editable ? `<form id="instagram-import-form"><label class="field">Instagram profile<input name="profileUrl" required maxlength="500" placeholder="https://www.instagram.com/yourshop/" autocomplete="off" autocapitalize="none" spellcheck="false"><small>A public profile URL or @handle.</small></label><label class="field">Posts to check<input name="limit" type="number" min="1" max="100" value="30" required><small>First accessible posts in profile order, including pinned posts.</small></label><p id="import-worker-status" class="soft-note">Checking importer availability…</p><p id="import-error" class="form-error" role="alert" hidden></p><button class="button primary" type="submit" id="start-import">Prepare my content ${icon('imports')}</button><p class="helper">Use a profile and media you have permission to share. Your uploaded products and edits stay saved.</p></form>` : `<p class="muted">Review collected posts and import progress. An owner or editor can start or resume an import.</p><p id="import-worker-status" class="soft-note">Checking importer availability…</p><p id="import-error" class="form-error" role="alert" hidden></p>`}</section><section class="panel"><div class="panel-heading"><div><p class="eyebrow">YOUR PROGRESS</p><h2>Saved, step by step.</h2></div><button class="quiet-link" id="refresh-imports">Refresh</button></div><p id="import-status-error" class="form-error" role="alert" hidden></p><div id="import-jobs"></div></section></div><section class="saved-source-section"><div class="panel-heading"><div><p class="eyebrow">YOUR SOURCE CONTENT</p><h2>${editable ? 'Turn a saved post into a piece.' : 'Saved Instagram posts'}</h2><p id="source-summary" class="muted">Checking saved posts…</p></div></div><label class="field source-link-filter">Show posts<select id="source-link-filter"><option value="all">All saved posts</option><option value="unlinked">No linked dress</option></select></label><nav class="source-pagination" aria-label="Saved Instagram post pages"><button type="button" class="button secondary" id="source-page-previous" data-source-page="previous" disabled>Previous</button><span id="source-page-summary" class="helper" role="status" tabindex="-1">Opening saved posts…</span><button type="button" class="button secondary" id="source-page-next" data-source-page="next" disabled>Next</button></nav><p id="source-page-status" class="helper" role="status"></p><p id="source-page-error" class="form-error" role="alert" hidden></p><div class="source-page-recovery"><button type="button" class="button secondary" id="source-page-retry" hidden>Try again</button><button type="button" class="button secondary" id="source-page-reset" hidden>Start at first page</button></div><div id="source-cards" class="source-cards"><p class="helper" role="status">Loading saved posts…</p></div><nav class="source-pagination" aria-label="Saved Instagram post pages at end of page"><button type="button" class="button secondary" id="source-page-previous-bottom" data-source-page="previous" disabled>Previous</button><span id="source-page-summary-bottom" class="helper"></span><button type="button" class="button secondary" id="source-page-next-bottom" data-source-page="next" disabled>Next</button></nav></section>`;
    const sourceCardsHost = $('#source-cards',root);
    const linkFilter = $('#source-link-filter',root);
    linkFilter.value = pageState.filter;
    const quantity = (count,label) => `${count} ${label}${count === 1 ? '' : 's'}`;
    const jobState = job => ({ queued: 'Waiting to start', leased: 'Collecting content', collecting: 'Collecting content', processing: 'Checking media', blocked: 'Needs attention', complete: 'Ready for review', completed: 'Ready for review', partial: 'Partly ready', failed: 'Processing paused', cancelled: 'Stopped' }[job.status] || job.stage?.replaceAll('_', ' ') || job.status);
    const sourceCard = source => {
        const photo = source.photos?.find(asset => assetUrl(asset)), video = source.videos?.find(asset => assetUrl(asset));
        const linked = Array.isArray(source.products) ? source.products : [], pendingDress = editable && hasPendingSourceDress(context, source.id);
        const canAttach = editable && (photo || video) && context.products.some(product => product.status !== 'archived');
        const open = linked.map(product => `<span class="source-association"><button type="button" class="button secondary small" data-source-open-product="${escape(product.id)}">Open ${escape(product.title)}${product.status === 'archived' ? ' (archived)' : ''}</button>${editable ? `<button type="button" class="quiet-link" data-source-correct="${escape(source.id)}" data-source-from="${escape(product.id)}" aria-label="Correct link to ${escape(product.title)}">Correct link</button>` : ''}</span>`).join('');
        return `<article class="source-card" data-source-id="${escape(source.id)}">${mediaTile(photo || video)}<div><p class="eyebrow">${photo && (photo.sourceSelection === 'seller_selected' || photo.id === source.suppliedPhoto?.assetId) ? 'SELLER-SELECTED PHOTO' : photo || video ? 'ORIGINAL MEDIA' : 'NEEDS AN IMAGE'}</p><p class="source-caption">${escape(source.caption || 'Saved Instagram post')}</p><div class="source-card-actions">${open}${editable && !photo ? `<button type="button" class="button secondary small" data-source-photo="${escape(source.id)}">Add a clean photo</button>` : ''}${editable && photo && !linked.length && !pendingDress ? `<button class="button secondary small" data-source-product="${escape(source.id)}">Create product</button>` : ''}${editable && (photo || pendingDress) ? `<button type="button" class="quiet-link" data-source-new-product="${escape(source.id)}">${pendingDress ? 'Resume dress creation' : linked.length ? 'Create another dress' : 'Choose files for new dress'}</button>` : ''}${canAttach ? `<button type="button" class="quiet-link" data-source-attach="${escape(source.id)}">Add to existing product</button>` : ''}${!photo && !video ? '<span class="helper">A clean original photo is needed to create a product from this post.</span>' : !photo && !linked.length ? '<span class="helper">Add a clean photo here, or add this video to a product with its own photo cover.</span>' : ''}${safeUrl(source.url) ? `<a class="quiet-link" href="${escape(safeUrl(source.url))}" target="_blank" rel="noopener noreferrer">Original post ${icon('external')}</a>` : ''}</div></div></article>`;
    };
    const syncPageControls = () => {
        if (!current()) return;
        const busy = loading || pendingSources.size > 0;
        linkFilter.disabled = busy;
        $('#source-cards',root).setAttribute('aria-busy',String(loading));
        for (const button of $$('[data-source-page="previous"]',root)) button.disabled = busy || pageState.index === 0;
        for (const button of $$('[data-source-page="next"]',root)) button.disabled = busy || cursorProblem || !hasSourcePage || !pageInfo.hasMore;
        const label = hasSourcePage ? `Page ${pageState.index + 1} · ${sources.length} ${sources.length === 1 ? 'post' : 'posts'}` : 'Saved posts';
        $('#source-page-summary',root).textContent = loading ? `Opening page ${(pendingPage ?? pageState.index) + 1}…` : label;
        $('#source-page-summary-bottom',root).textContent = loading ? 'Loading…' : label;
        $('#refresh-imports',root).disabled = loading;
        $('#source-page-retry',root).disabled = loading;
        $('#source-page-reset',root).disabled = loading;
        for (const button of $$('[data-source-open-product],[data-source-correct],[data-source-attach],[data-source-product],[data-source-photo],[data-source-new-product]',root)) button.disabled = busy || cursorProblem;
    };
    const drawJobs = () => {
        const online = worker.online === true;
        $('#import-worker-status', root).textContent = online ? 'The importer is ready.' : 'The importer is currently offline. Your request can wait safely in the queue.';
        $('#import-jobs', root).innerHTML = jobs.map(job => `<article class="import-job"><div><strong>${escape(jobState(job))}</strong><small>${escape(job.stage?.replaceAll('_', ' ') || 'Instagram import')}</small></div><p>${Number(job.progress?.saved || 0)} posts saved · ${Number(job.progress?.usable || 0)} usable sources${job.progress?.drafts !== undefined ? ' · ' + Number(job.progress.drafts) + ' drafts' : ''}</p>${job.error?.message ? `<p class="soft-note">${escape(job.error.message)}</p>` : ''}${editable && ['blocked', 'partial', 'failed'].includes(job.status) ? `<button class="button secondary small" data-resume-job="${escape(job.id)}" ${pendingJobs.has(job.id) ? 'disabled' : ''}>Resume import</button><p class="helper">Continue this request using its saved content. Completed uploads and product edits stay saved.</p>` : ''}${editable && ['queued', 'leased', 'collecting', 'processing', 'blocked', 'partial'].includes(job.status) ? `<button class="quiet-link" data-cancel-job="${escape(job.id)}" ${pendingJobs.has(job.id) ? 'disabled' : ''}>Stop import</button>` : ''}</article>`).join('') || '<div class="quiet-empty"><span>' + icon('imports') + '</span><p>Your import progress will appear here.</p><small>Saved media stays available if a later step pauses.</small></div>';
    };
    const drawSources = () => {
        if (!hasSourcePage || !current()) return;
        const matches = pageState.filter === 'unlinked' ? `${quantity(summary.totalMatching,'post')} with no linked dress. ` : '';
        const total = Number.isSafeInteger(summary.totalCaptured) ? `${quantity(summary.totalCaptured,'saved post')} in this shop. ` : '';
        $('#source-summary', root).textContent = summary.scope === 'page' ? `${matches}${total}This page: ${quantity(sources.length,'post')} · ${quantity(summary.photos || 0,'photo')} · ${quantity(summary.videos || 0,'video')} · ${quantity(summary.usable || 0,'post')} with usable photos.` : `Showing ${quantity(sources.length,'post')} on this page. Additional counts are unavailable.`;
        $('#source-cards', root).innerHTML = sources.map(sourceCard).join('') || (pageState.filter === 'unlinked' && summary.totalCaptured > 0
            ? emptyState('Every saved post has a linked dress.', 'Choose All saved posts to review those links.')
            : emptyState('Your source content will appear here.', 'You can also add photos and videos directly from Media.'));
        enableImageFallback($('#source-cards', root));
        syncPageControls();
    };
    const draw = () => { if (!current()) return; drawJobs(); drawSources(); };
    const load = ({afterCurrent = false,targetIndex = pageState.index,cursor = pageState.cursors[targetIndex] || null,reset = false,filter = pageState.filter} = {}) => {
        if (!current()) return Promise.resolve(false);
        if (loadPromise) {
            if (!afterCurrent) return loadPromise;
            if (!queuedRefresh) queuedRefresh = loadPromise.then(() => { queuedRefresh = null; return load(); });
            return queuedRefresh;
        }
        const requested = {targetIndex,cursor,reset,filter};
        if (reset || targetIndex !== pageState.index || cursor !== (pageState.cursors[pageState.index] || null)) pageIntent++;
        lastPageRequest = requested; loading = true; pendingPage = targetIndex;
        $('#source-page-status',root).textContent = `Loading page ${targetIndex + 1}…${hasSourcePage ? ` Page ${pageState.index + 1} remains shown until it is ready.` : ''}`; syncPageControls();
        loadPromise = (async () => {
            try {
                const [jobResult,sourceResult] = await Promise.allSettled([shopApi({id:selectedShopId},'imports'),shopApi({id:selectedShopId},sourcesPath(cursor,filter))]);
                if (!current()) return false;
                if (jobResult.status === 'fulfilled') {
                    jobs = (jobResult.value.jobs || []).filter(job=>job.kind === 'instagram_import'); worker = jobResult.value.worker || {};
                    setError($('#import-status-error',root),''); drawJobs();
                } else {
                    setError($('#import-status-error',root),'Import progress could not be refreshed. Saved posts are still available below. Try Refresh.');
                    if ([403,404].includes(jobResult.reason?.status)) { await context.refreshShop().catch(()=>{}); if (!current()) return false; }
                }
                try {
                    if (sourceResult.status === 'rejected') throw sourceResult.reason;
                    let b = sourceResult.value;
                    // Linking the last card on a later page can exhaust its cursor.
                    // Resolve outstanding posts before committing the new view.
                    if (filter === 'unlinked' && targetIndex > 0 && b.sources?.length === 0) {
                        targetIndex = 0; cursor = null; reset = true;
                        if (b.summary?.totalMatching > 0) b = await shopApi({id:selectedShopId},sourcesPath(null,filter));
                        if (!current()) return false;
                    }
                    if (filter === 'unlinked' && (!Number.isSafeInteger(b.summary?.totalMatching) ||
                        b.summary.totalMatching < 0 || b.summary.totalMatching > b.summary.totalCaptured ||
                        !Number.isSafeInteger(b.summary.totalCaptured) || b.sources?.some(item=>item.productIds?.length))) {
                        throw Error('The saved-post filter could not be verified. Try again.');
                    }
                    if (!Array.isArray(b.sources) || b.sources.length > PAGE_SIZE || typeof b.pageInfo?.hasMore !== 'boolean' || b.pageInfo.hasMore && (typeof b.pageInfo.nextCursor !== 'string' || !b.pageInfo.nextCursor)) throw Error('Saved post paging could not be verified. Try again.');
                    if (reset) pageState.cursors = [null];
                    else if (pageState.cursors[targetIndex] !== cursor) { pageState.cursors.splice(targetIndex); pageState.cursors[targetIndex] = cursor; }
                    pageState.index = targetIndex; pageState.filter = filter; linkFilter.value = filter;
                    sources = b.sources; summary = b.summary || {}; pageInfo = {hasMore:b.pageInfo.hasMore,nextCursor:b.pageInfo.hasMore ? b.pageInfo.nextCursor : null};
                    hasSourcePage = true; cursorProblem = false;
                    setError($('#source-page-error',root),''); $('#source-page-retry',root).hidden = true; $('#source-page-reset',root).hidden = true;
                    $('#source-page-status',root).textContent = 'Oldest saved posts first · up to 25 per page.';
                    drawSources(); return true;
                } catch (error) {
                    if (current()) {
                        linkFilter.value = pageState.filter;
                        cursorProblem = ['invalid_source_cursor','source_cursor_stale'].includes(error.code);
                        setError($('#source-page-error',root),cursorProblem ? 'Saved post paging changed. Start at the first page, or use Previous to return to a visited page.' : error);
                        $('#source-page-reset',root).hidden = !cursorProblem;
                        $('#source-page-retry',root).hidden = cursorProblem;
                        $('#source-page-status',root).textContent = hasSourcePage ? `Page ${pageState.index + 1} remains shown. ${cursorProblem ? 'Choose a saved page or start again.' : 'Try again to continue.'}` : 'Saved posts could not be loaded. Try again.';
                        if ([403,404].includes(error.status)) await context.refreshShop().catch(()=>{});
                    }
                    return false;
                }
            } finally { loading = false; pendingPage = null; if (current()) syncPageControls(); }
        })().finally(()=>{loadPromise=null;});
        return loadPromise;
    };
    await load();
    if (!current()) return;
    linkFilter.onchange = () => load({targetIndex:0,cursor:null,reset:true,filter:linkFilter.value});
    $('#refresh-imports',root).onclick = () => load();
    $('#source-page-retry',root).onclick = () => load(lastPageRequest || {});
    $('#source-page-reset',root).onclick = () => load({targetIndex:0,cursor:null,reset:true});
    const pageClick = async event => {
        const button = event.target.closest('[data-source-page]'); if (!button || button.disabled || loading || !current()) return;
        const next = button.dataset.sourcePage === 'next';
        const targetIndex = next ? pageState.index + 1 : pageState.index - 1;
        if (targetIndex < 0 || next && (!pageInfo.hasMore || !pageInfo.nextCursor)) return;
        const loaded = await load({targetIndex,cursor:next ? pageInfo.nextCursor : pageState.cursors[targetIndex]});
        if (loaded && current()) { $('.saved-source-section',root)?.scrollIntoView({block:'start',behavior:'instant'}); $('#source-page-summary',root).focus({preventScroll:true}); }
    };
    root.addEventListener('click',pageClick);
    const importForm = $('#instagram-import-form', root);
    if (importForm) importForm.onsubmit = async (event) => { event.preventDefault(); const form = event.currentTarget; if (startingImport || !form.reportValidity()) return; startingImport = true; const button = $('#start-import', root); buttonBusy(button, true, 'Adding to queue…'); setError($('#import-error', root), ''); try {
        if (!await requireShopEdit(context) || stopped || !root.isConnected) return;
        let profileUrl = form.elements.profileUrl.value.trim();
        if (/^@?[a-zA-Z0-9._]{1,30}$/.test(profileUrl))
            profileUrl = 'https://www.instagram.com/' + profileUrl.replace(/^@/, '') + '/';
        await shopApi(context.shop, 'imports', { method: 'POST', data: { profileUrl, limit: Number(form.elements.limit.value), requestId: crypto.randomUUID() } });
        toast('Your import is saved in the queue.');
        await load({afterCurrent:true});
    }
    catch (error) {
        setError($('#import-error', root), error);
    }
    finally {
        startingImport = false; buttonBusy(button, false);
    } };
    root.addEventListener('click', async (event) => { const action = event.target.closest('[data-cancel-job], [data-resume-job]'); if (action) {
        const resume = action.hasAttribute('data-resume-job'), jobId = resume ? action.dataset.resumeJob : action.dataset.cancelJob;
        if (pendingJobs.has(jobId)) return;
        pendingJobs.add(jobId);
        buttonBusy(action, true, resume ? 'Resuming…' : 'Stopping…');
        setError($('#import-error', root), '');
        try {
            if (!await requireShopEdit(context) || stopped || !root.isConnected) return;
            await shopApi(context.shop, 'imports/' + jobId + (resume ? '/retry' : '/cancel'), { method: 'POST', data: {} });
            if (resume)
                toast('Your saved import is queued to continue.');
            await load({afterCurrent:true});
        }
        catch (error) {
            if (!stopped)
                setError($('#import-error', root), error);
        }
        finally {
            pendingJobs.delete(jobId);
            buttonBusy(action, false);
            if (!stopped)
                draw();
        }
        return;
    }
        const supplyPhoto = event.target.closest('[data-source-photo]');
        if (supplyPhoto) {
            if (loading || cursorProblem || !current() || pendingSources.has(supplyPhoto.dataset.sourcePhoto)) return;
            const source = sources.find(item => item.id === supplyPhoto.dataset.sourcePhoto); if (!source) return;
            const intent = pageIntent, origin = () => current() && pageIntent === intent;
            pendingSources.add(source.id); syncPageControls();
            try {
                if (!await requireShopEdit(context) || !origin()) return;
                closePhoto?.({force:true});
                closePhoto = openSourcePhoto(source, context, {sourcesPath:sourcesPath(), isOriginCurrent:origin, onSaved:async () => {
                    if (!origin()) return;
                    toast('Seller-selected photo added to this saved post. Products and your live website stay as saved.');
                    await load({afterCurrent:true});
                }});
            } finally { pendingSources.delete(source.id); if (current()) syncPageControls(); }
            return;
        }
        const open = event.target.closest('[data-source-open-product]');
        if (open) {
            if (loading || cursorProblem || !current()) return;
            const intent = pageIntent, origin = () => current() && pageIntent === intent;
            buttonBusy(open, true, 'Opening…');
            try { const result = await shopApi({id:selectedShopId}, 'products/' + encodeURIComponent(open.dataset.sourceOpenProduct)); if (origin()) { if (canEditShop(context)) openProductEditor(result.product, context,{isOriginCurrent:origin}); else openProductDetails(result.product); } }
            catch (error) { if (!stopped) setError($('#import-error', root), error); }
            finally { buttonBusy(open, false); }
            return;
        }
        const correct = event.target.closest('[data-source-correct]');
        if (correct) {
            if (loading || cursorProblem || !current()) return;
            if (!await requireShopEdit(context) || loading || cursorProblem || !current()) return;
            const source = sources.find(item => item.id === correct.dataset.sourceCorrect);
            if (!source) return;
            closeCorrection?.({force:true});
            closeCorrection = openSourceCorrection(source, correct.dataset.sourceFrom, context, {
                sourcesPath:sourcesPath(),
                onSaved: async () => { if (!stopped && root.isConnected && context.shop?.id === selectedShopId) await load({afterCurrent:true}); },
                onEditGallery: async id => {
                    if (stopped || context.shop?.id !== selectedShopId) return;
                    await context.navigate('collection');
                    if (context.shop?.id !== selectedShopId || !canEditShop(context)) return;
                    const collectionGrid = $('#collection-grid');
                    if (!collectionGrid) return;
                    const result = await shopApi({id: selectedShopId}, 'products/' + encodeURIComponent(id));
                    if (context.shop?.id === selectedShopId && canEditShop(context) && collectionGrid.isConnected && $('#collection-grid') === collectionGrid) await openProductEditor(result.product, context);
                }
            });
            return;
        }
        const attach = event.target.closest('[data-source-attach]');
        if (attach) {
            if (loading || cursorProblem || !current() || pendingSources.has(attach.dataset.sourceAttach)) return;
            const source = sources.find(item => item.id === attach.dataset.sourceAttach); if (!source) return;
            const intent = pageIntent, origin = () => current() && pageIntent === intent;
            pendingSources.add(source.id); syncPageControls();
            try {
                if (!await requireShopEdit(context) || !origin()) return;
                closeAttachment?.({force:true});
                closeAttachment = openSourceAttachment(source, context, async result => {
                    if (!origin() || !await context.refreshShop() || !origin()) return;
                    const data = await shopApi({id:selectedShopId}, 'products'); if (!origin()) return;
                    context.products = data.products || [];
                    await load({afterCurrent:true}); if (!origin()) return;
                    toast(result.reused ? 'This save is confirmed. Your current product edits stay saved.' : result.addedMedia === 0 ? 'Selection confirmed. These files are already in the product gallery.' : 'Selected files added to the product draft. Review it before publishing.');
                    openProductEditor(result.product, context, {isOriginCurrent:origin});
                }, {sourcesPath:sourcesPath(), isOriginCurrent:origin});
            } finally { pendingSources.delete(source.id); if (current()) syncPageControls(); }
            return;
        }
        const newDress = event.target.closest('[data-source-new-product]');
        if (newDress) {
            if (loading || cursorProblem || !current() || pendingSources.has(newDress.dataset.sourceNewProduct)) return;
            const source = sources.find(item => item.id === newDress.dataset.sourceNewProduct); if (!source) return;
            const intent = pageIntent, origin = () => current() && pageIntent === intent;
            pendingSources.add(source.id); syncPageControls();
            try {
                if (!await requireShopEdit(context) || !origin()) return;
                closeDress?.({force:true});
                closeDress = openSourceDress(source, context, async result => {
                    if (!origin() || !await context.refreshShop() || !origin()) return;
                    const data = await shopApi({id:selectedShopId}, 'products'); if (!origin()) return;
                    context.products = data.products || [];
                    await load({afterCurrent:true}); if (!origin()) return;
                    toast(result.reused ? 'The same dress save is confirmed. Current seller edits stay saved.' : 'Your new private dress is saved. Review its details before publishing.');
                    openProductEditor(result.product, context, {isOriginCurrent:origin});
                }, {sourcesPath:sourcesPath(), isOriginCurrent:origin});
            } finally { pendingSources.delete(source.id); if (current()) syncPageControls(); }
            return;
        }
        const create = event.target.closest('[data-source-product]'); if (create) {
        const source = sources.find(item => item.id === create.dataset.sourceProduct);
        if (source && hasPendingSourceDress(context, source.id)) { toast('A dress creation save needs checking. Use Resume dress creation before starting another dress.'); await load(); return; }
        if (!source || loading || cursorProblem || !current() || pendingSources.has(source.id)) return; pendingSources.add(source.id); syncPageControls();
        buttonBusy(create, true, 'Creating draft…');
        try {
            if (!await requireShopEdit(context) || stopped || !root.isConnected || context.shop?.id !== selectedShopId) return;
            const result = await shopApi({id: selectedShopId}, 'sources/' + source.id + '/product', { method: 'POST', data: {expectedSourceVersion: source.version} });
            if (!await context.refreshShop() || stopped || !root.isConnected || context.shop?.id !== selectedShopId) return;
            const data = await shopApi({id: selectedShopId}, 'products');
            if (stopped || !root.isConnected || context.shop?.id !== selectedShopId) return;
            context.products = data.products || [];
            await load({afterCurrent:true});
            if (stopped || !root.isConnected || context.shop?.id !== selectedShopId) return;
            toast('A private product draft is ready.');
            openProductEditor(result.product, context);
        }
        catch (error) {
            if (!stopped && root.isConnected) { setError($('#import-error', root), error); if (error.status === 409) await load(); }
        }
        finally {
            pendingSources.delete(source.id); buttonBusy(create, false); if (current()) syncPageControls();
        }
    } });
    const poll = async () => { await load(); if (!stopped)
        timer = setTimeout(poll, 7000); };
    timer = setTimeout(poll, 7000);
    return () => { stopped = true; clearTimeout(timer); root.removeEventListener('click',pageClick); closeAttachment?.({force:true}); closeCorrection?.({force:true}); closePhoto?.({force:true}); closeDress?.({force:true}); };
}
export async function renderSettings(root, context) {
    const selectedShopId = context.shop.id;
    const data = await shopApi({id: selectedShopId}, ''), insights = await shopApi({id: selectedShopId}, 'insights').catch(() => null);
    if (!root.isConnected || context.shop?.id !== selectedShopId) return;
    context.shop = data.shop;
    const shop = context.shop, editable = canEditShop(context);
    const sharing = shop.publishedRevisionId ? `<p class="muted">Customers see your last publication. Draft changes stay in your workspace.</p><p class="shop-address">${escape(location.origin + '/v2/s/' + shop.slug)}</p><a class="button secondary full" href="/v2/s/${escape(shop.slug)}" target="_blank" rel="noopener noreferrer">Open website ${icon('external')}</a><button class="quiet-link" type="button" id="copy-shop-url">Copy website link</button>` : `<p class="muted">Your website has not been published yet. Preview your saved draft privately while you finish its details.</p><button class="button secondary full" type="button" id="private-shop-preview">Private preview</button>${editable ? '<button class="quiet-link" type="button" id="prepare-shop-publication">Prepare to publish</button>' : ''}`;
    root.innerHTML = `<div class="page-heading"><div><p class="eyebrow">SHOP SETTINGS</p><h1>The details behind your door.</h1><p class="page-description">Help customers find you and start the right conversation.</p></div></div>${editable ? '' : readOnlyNotice}<div class="settings-layout">${editable ? `<form class="panel" id="shop-settings-form"><h2>Your shop details</h2><label class="field">Shop name<input name="name" value="${escape(shop.name)}" required maxlength="100"></label><label class="field">Shop address<div class="input-prefix"><span>/v2/s/</span><input name="slug" value="${escape(shop.slug)}" ${shop.publishedRevisionId ? 'readonly' : ''} required minlength="${SHOP_ADDRESS_MIN}" maxlength="${SHOP_ADDRESS_MAX}" pattern="${escape(SHOP_ADDRESS_PATTERN)}" autocapitalize="none"></div><small>${shop.publishedRevisionId ? 'Your published address stays stable for customers.' : 'Choose the address customers will use.'}</small></label><label class="field">Instagram handle<input name="instagramHandle" value="${escape(shop.instagramHandle)}" placeholder="@yourshop" maxlength="30"></label><label class="field">WhatsApp number<input name="whatsappNumber" value="${escape(shop.whatsappNumber)}" type="tel" autocomplete="tel" placeholder="+91 98765 43210"><small>Include your country code. Customers open your chat with the selected product attached.</small></label><label class="field">About your shop<textarea name="description" rows="4" maxlength="2000">${escape(shop.description)}</textarea></label><p class="form-error" role="alert" hidden></p><button class="button primary" type="submit">Save shop details</button></form>` : `<section class="panel" data-saved-shop-details><h2>Saved shop details</h2><dl class="saved-facts">${[['Shop name', shop.name], ['Shop address', '/v2/s/' + shop.slug], ['Instagram handle', shop.instagramHandle], ['WhatsApp number', shop.whatsappNumber], ['About your shop', shop.description]].map(([label, value]) => `<div><dt>${escape(label)}</dt><dd>${escape(value || 'Not provided')}</dd></div>`).join('')}</dl></section>`}<div><section class="panel share-panel"><p class="eyebrow">YOUR OWN CORNER</p><h2>One link. Your collection.</h2>${sharing}</section><section class="panel insights-panel"><p class="eyebrow">A LITTLE PERSPECTIVE</p><h2>Website insights</h2><div class="insights-grid">${[['visits', 'Visits'], ['productOpens', 'Product opens'], ['reelPlays', 'Reel plays'], ['whatsappTaps', 'WhatsApp taps']].map(([key, label]) => `<div><strong>${insights ? Number(insights.summary?.[key] || 0) : '—'}</strong><span>${label}</span></div>`).join('')}</div><p class="helper">${insights ? 'WhatsApp taps show enquiry intent. They do not confirm a sent message or sale.' : 'Insights will appear when measurement is available.'}</p></section></div></div>`;
    const form = $('#shop-settings-form', root);
    form?.addEventListener('input', () => context.setDirty(true));
    let settingsSaving = false;
    if (form) form.onsubmit = async (event) => { event.preventDefault(); if (settingsSaving || !form.reportValidity()) return; settingsSaving = true; const button = $('button[type=submit]', form); buttonBusy(button, true); setError($('.form-error', form), ''); try {
        if (!await requireShopEdit(context) || !root.isConnected || context.shop?.id !== selectedShopId) return;
        const result = await shopApi(shop, '', { method: 'PATCH', data: { expectedVersion: shop.draftVersion, name: form.elements.name.value.trim(), slug: form.elements.slug.value.trim(), instagramHandle: form.elements.instagramHandle.value.trim().replace(/^@/, ''), whatsappNumber: form.elements.whatsappNumber.value.trim(), description: form.elements.description.value.trim() } });
        if (!root.isConnected || context.shop?.id !== selectedShopId) return;
        context.setDirty(false);
        context.shop = result.shop;
        history.replaceState(null, '', '/v2/seller/' + result.shop.slug);
        toast('Shop details saved in your draft.');
        await context.refresh();
    }
    catch (error) {
        setError($('.form-error', form), error);
    }
    finally {
        settingsSaving = false; buttonBusy(button, false);
    } };
    $('#private-shop-preview', root)?.addEventListener('click', () => context.preview());
    $('#prepare-shop-publication', root)?.addEventListener('click', () => context.navigate('website'));
    $('#copy-shop-url', root)?.addEventListener('click', async () => { try {
        await navigator.clipboard.writeText(location.origin + '/v2/s/' + shop.slug);
        toast('Website link copied.');
    }
    catch {
        toast('Your website link is shown above.');
    } });
}
