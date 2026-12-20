import {canEditShop, requireShopEdit} from './permissions.mjs';
import {shopApi} from './api.mjs';
import {$, $$, escape, assetUrl, safeUrl, mediaTile, setError, toast, buttonBusy, enableImageFallback} from './dom.mjs';

const eligibleMedia = asset => ['photo', 'video'].includes(asset?.kind) && asset.validationStatus === 'ready' && Boolean(assetUrl(asset));
const sourceMedia = source => {
    const byId = new Map([...(source.photos || []), ...(source.videos || [])].filter(eligibleMedia).map(asset => [asset.id, asset]));
    const order = Array.isArray(source.mediaOrder) ? source.mediaOrder : [...byId.keys()];
    const seen = new Set();
    return order.map(id => byId.get(id)).filter(asset => { if (!asset || seen.has(asset.id)) return false; seen.add(asset.id); return true; });
};
const quantity = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** A confirmed command names one destination and an exact subset; retries retain that command. */
export function openSourceAttachment(source, context, onSaved, {sourcesPath = 'sources', isOriginCurrent = () => true} = {}) {
    if (!canEditShop(context)) return () => {};
    const shop = {id: context.shop.id}, accountId = context.accountId, dialog = document.createElement('dialog');
    const controller = new AbortController(), opener = document.activeElement;
    let disposed = false, loading = false, targetLoading = false, saving = false, stale = true, targetRun = 0;
    let products = [], currentSource = source, files = [], selection = new Set(), selectionInitialized = false;
    let destination = null, pendingCommand = null;
    const current = () => !disposed && dialog.isConnected && context.shop?.id === shop.id && context.accountId === accountId && isOriginCurrent();
    dialog.id = 'source-attachment-dialog'; dialog.className = 'small-dialog source-attachment-dialog';
    dialog.setAttribute('aria-labelledby', 'source-attachment-heading');
    dialog.innerHTML = `<form id="source-attachment-form"><header class="dialog-header"><h2 id="source-attachment-heading">Choose files for a product</h2><button type="button" class="icon-button" data-close-source-attachment aria-label="Close source attachment">×</button></header><div class="dialog-body"><section class="source-attachment-post" aria-label="Saved Instagram post"><strong>This saved post</strong><p id="source-attachment-caption"></p><a class="quiet-link" id="source-attachment-original" target="_blank" rel="noopener noreferrer" hidden>Original post</a></section><label class="field">Existing product<select name="productId" required disabled><option value="">Loading your products…</option></select></label><section id="source-attachment-target-preview" class="source-attachment-target" aria-label="Destination product preview" hidden></section><p id="source-attachment-empty" class="helper" hidden></p><div class="source-attachment-selection-tools"><strong>Files from this post</strong><div><button type="button" class="quiet-link" id="source-attachment-select-all" disabled>Select all</button><button type="button" class="quiet-link" id="source-attachment-select-none" disabled>Select none</button></div></div><p class="helper">Choose only the views for this product. Selected files append in post order; existing details, gallery order and the chosen cover stay unchanged.</p><p id="source-attachment-selection-summary" class="helper" role="status">Checking saved files…</p><fieldset id="source-attachment-files" class="source-attachment-media" disabled><legend class="visually-hidden">Choose saved photos and videos</legend></fieldset><p id="source-attachment-status" class="helper" role="status">Checking the saved post and products…</p><p id="source-attachment-error" class="form-error" role="alert" hidden></p><button class="quiet-link" type="button" data-refresh-source-products>Refresh post and products</button></div><footer class="dialog-footer"><p id="source-attachment-confirm-summary" class="helper" role="status">Choose a destination product.</p><div class="action-row"><button class="button secondary" type="button" data-cancel-source-attachment>Cancel</button><button class="button primary" type="submit" id="attach-source-submit" disabled>Add selected files</button></div><p class="helper">Your live website stays as saved until you publish.</p></footer></form>`;
    document.body.append(dialog); dialog.showModal();
    const form = $('#source-attachment-form', dialog), select = form.elements.productId, submit = $('#attach-source-submit', dialog);
    const error = $('#source-attachment-error', dialog), status = $('#source-attachment-status', dialog), mediaRoot = $('#source-attachment-files', dialog);
    const summary = $('#source-attachment-selection-summary', dialog), targetPreview = $('#source-attachment-target-preview', dialog), refresh = $('[data-refresh-source-products]', dialog);
    const selectedFiles = () => files.filter(asset => selection.has(asset.id));
    const selectionIssue = () => {
        const selected = selectedFiles();
        if (!selected.length) return 'Choose at least one saved photo or video.';
        if (selected.length > 36 || selected.filter(asset => asset.kind === 'photo').length > 24 || selected.filter(asset => asset.kind === 'video').length > 12)
            return 'Choose up to 24 photos and 12 videos for one product.';
        return '';
    };
    const sync = () => {
        if (!current()) return;
        const busy = loading || saving, frozen = busy || Boolean(pendingCommand) || !canEditShop(context);
        select.disabled = frozen || !products.length;
        mediaRoot.disabled = frozen || stale;
        $('#source-attachment-select-all', dialog).disabled = frozen || stale || !files.length;
        $('#source-attachment-select-none', dialog).disabled = frozen || stale || !selection.size;
        refresh.disabled = busy || Boolean(pendingCommand);
        for (const closeButton of $$('[data-close-source-attachment],[data-cancel-source-attachment]', dialog)) closeButton.disabled = saving;
        for (const input of $$('[data-source-asset]', dialog)) input.checked = selection.has(input.dataset.sourceAsset);
        const selected = selectedFiles(), photos = selected.filter(asset => asset.kind === 'photo').length, videos = selected.length - photos;
        const existing = new Set((destination?.media || []).map(asset => asset.id)), newCount = selected.filter(asset => !existing.has(asset.id)).length;
        summary.textContent = `${quantity(selected.length, 'file')} selected · ${quantity(photos, 'photo')} · ${quantity(videos, 'video')}. ${destination ? quantity(newCount, 'new file') + ' for this gallery; duplicates are skipped.' : 'Files stay in their saved post order.'}`;
        $('#source-attachment-confirm-summary', dialog).textContent = destination ? `${quantity(selected.length, 'selected file')} → ${destination.title}` : 'Choose a destination product.';
        submit.disabled = busy || !canEditShop(context) || (!pendingCommand && (stale || targetLoading || !destination || Boolean(selectionIssue())));
        if (!saving) submit.textContent = pendingCommand ? 'Retry this save' : 'Add selected files';
    };
    const renderPost = () => {
        $('#source-attachment-caption', dialog).textContent = currentSource.caption || 'Saved Instagram post';
        const link = $('#source-attachment-original', dialog), url = safeUrl(currentSource.url);
        link.hidden = !url; if (url) { link.href = url; link.textContent = url; } else link.removeAttribute('href');
    };
    const renderFiles = () => {
        for (const video of $$('video', mediaRoot)) video.pause();
        const existing = new Set((destination?.media || []).map(asset => asset.id));
        mediaRoot.innerHTML = '<legend class="visually-hidden">Choose saved photos and videos</legend>' + files.map((asset, index) => `<article class="source-attachment-file">${asset.kind === 'video' ? `<div class="media-visual is-video"><video src="${escape(assetUrl(asset))}" controls playsinline preload="metadata" aria-label="Saved post video, file ${index + 1}"></video></div>` : mediaTile(asset)}<label class="source-attachment-file-choice"><input type="checkbox" data-source-asset="${escape(asset.id)}" ${selection.has(asset.id) ? 'checked' : ''}><span>File ${index + 1} · ${asset.kind === 'video' ? 'Video' : asset.sourceSelection === 'seller_selected' ? 'Seller-selected photo' : 'Photo'}${existing.has(asset.id) ? '<small>Already in this gallery</small>' : ''}</span></label></article>`).join('');
        enableImageFallback(mediaRoot); sync();
    };
    const renderTarget = () => {
        targetPreview.hidden = !destination;
        if (!destination) { targetPreview.replaceChildren(); return; }
        const media = destination.media || [], cover = media.find(asset => asset.id === destination.coverAssetId && asset.kind === 'photo') || media.find(asset => asset.kind === 'photo');
        targetPreview.innerHTML = `${mediaTile(cover)}<div><p class="eyebrow">DESTINATION PRODUCT</p><h3 id="source-attachment-target-title"></h3><p class="helper">${quantity(media.filter(asset => asset.kind === 'photo').length, 'photo')} · ${quantity(media.filter(asset => asset.kind === 'video').length, 'video')} currently saved</p><p class="helper">${currentSource.productIds?.includes(destination.id) ? 'Already linked to this post. This is a new, explicit file selection.' : 'Only the selected files and original post link will be added.'}</p></div>`;
        $('#source-attachment-target-title', dialog).textContent = destination.title;
        const image = $('img', targetPreview); if (image) image.alt = cover?.altText?.trim() || destination.title;
        enableImageFallback(targetPreview);
    };
    const close = ({force = false} = {}) => {
        if (saving && !force) { toast('Wait for the current attachment to finish.'); return; }
        if (disposed) return;
        disposed = true; controller.abort(); targetRun++;
        for (const video of $$('video', dialog)) video.pause();
        dialog.close(); dialog.remove(); if (opener?.isConnected) opener.focus({preventScroll:true});
    };
    const refreshDeniedAccess = async failure => {
        if (![403, 404].includes(failure.status) || !current()) return;
        await context.refreshShop().catch(() => {});
        if (current() && !canEditShop(context)) close({force:true});
    };
    const loadTarget = async id => {
        const run = ++targetRun; destination = null; targetLoading = Boolean(id); renderTarget(); sync();
        if (!id) { renderFiles(); return; }
        status.textContent = 'Checking the destination product…';
        try {
            const result = await shopApi(shop, 'products/' + encodeURIComponent(id), {signal:controller.signal});
            if (!current() || run !== targetRun || select.value !== id) return;
            if (result.product?.id !== id || result.product.status === 'archived') throw Error('This product is no longer available. Refresh and choose a current product.');
            destination = result.product; renderTarget(); renderFiles();
            status.textContent = 'Review the destination and selected files before adding them.';
        } catch (failure) {
            if (current() && run === targetRun) { await refreshDeniedAccess(failure); if (current()) setError(error, failure); }
        } finally { if (run === targetRun) { targetLoading = false; sync(); } }
    };
    const load = async () => {
        if (!current() || loading || saving || pendingCommand) return;
        loading = true; stale = true; targetRun++; targetLoading = false; setError(error, ''); status.textContent = 'Checking the saved post and products…'; sync();
        try {
            if (!await requireShopEdit(context) || !current()) { if (current()) setError(error, 'Your editing access could not be checked. Refresh to try again.'); return; }
            const [data, sources] = await Promise.all([shopApi(shop, 'products', {signal:controller.signal}), shopApi(shop, sourcesPath, {signal:controller.signal})]);
            if (!current()) return;
            const found = (sources.sources || []).find(item => item.id === source.id);
            if (!found) throw Error('This post is no longer in the displayed results. Close this dialog and refresh Imports to find it again.');
            currentSource = found; const nextFiles = sourceMedia(found), eligible = new Set(nextFiles.map(asset => asset.id));
            const removed = [...selection].filter(id => !eligible.has(id)).length;
            selection = selectionInitialized ? new Set([...selection].filter(id => eligible.has(id))) : new Set(eligible);
            selectionInitialized = true; files = nextFiles; renderPost();
            products = (data.products || []).filter(product => product.status !== 'archived');
            const previous = select.value;
            select.innerHTML = '<option value="">Choose a product</option>' + products.map(product => `<option value="${escape(product.id)}">${escape(product.title)}${currentSource.productIds?.includes(product.id) ? ' · already linked' : ''}</option>`).join('');
            if (products.some(product => product.id === previous)) select.value = previous;
            const empty = $('#source-attachment-empty', dialog); empty.hidden = Boolean(products.length); empty.textContent = 'Create or restore a product in Collection before adding these files.';
            stale = false; renderFiles(); await loadTarget(select.value);
            if (!current()) return;
            if (removed) setError(error, `${quantity(removed, 'selected file')} no longer available. Review the remaining selection before adding it.`);
            status.textContent = files.length ? 'Choose a destination and the files that belong to that product.' : 'This post has no usable saved files. Add a clean photo from Imports or return when its video is ready.';
        } catch (failure) {
            await refreshDeniedAccess(failure);
            if (current()) { setError(error, failure); status.textContent = 'Nothing was added. Refresh to try again.'; }
        } finally { loading = false; sync(); }
    };
    select.onchange = () => { if (!current() || loading || saving || pendingCommand) return; setError(error, ''); loadTarget(select.value); };
    mediaRoot.onchange = event => {
        const input = event.target.closest('[data-source-asset]'); if (!input || !current() || loading || saving || stale || pendingCommand) return;
        if (input.checked) selection.add(input.dataset.sourceAsset); else selection.delete(input.dataset.sourceAsset);
        setError(error, selectionIssue()); sync();
    };
    $('#source-attachment-select-all', dialog).onclick = () => { if (!current() || loading || saving || stale || pendingCommand) return; selection = new Set(files.map(asset => asset.id)); setError(error, selectionIssue()); sync(); };
    $('#source-attachment-select-none', dialog).onclick = () => { if (!current() || loading || saving || stale || pendingCommand) return; selection.clear(); setError(error, ''); sync(); };
    for (const button of $$('[data-close-source-attachment],[data-cancel-source-attachment]', dialog)) button.onclick = () => close();
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); }); refresh.onclick = load;
    form.onsubmit = async event => {
        event.preventDefault(); if (!current() || saving || loading || submit.disabled || !form.reportValidity()) return;
        const command = pendingCommand || {productId:destination.id, expectedVersion:destination.version, expectedSourceVersion:currentSource.version, assetIds:selectedFiles().map(asset => asset.id), requestId:crypto.randomUUID()};
        saving = true; buttonBusy(submit, true, pendingCommand ? 'Checking this save…' : 'Adding selected files…'); setError(error, ''); sync();
        try {
            if (!await requireShopEdit(context) || !current()) { if (current()) setError(error, 'Your editing access could not be checked. Try again.'); return; }
            pendingCommand = command;
            const result = await shopApi(shop, `sources/${encodeURIComponent(source.id)}/attach`, {method:'POST', data:command});
            if (!current()) return;
            if (result.requestId !== command.requestId || result.product?.id !== command.productId) throw Error('The save acknowledgement could not be verified. Retry this same save.');
            saving = false; close();
            try { await onSaved(result); } catch { toast('The selected media was saved. Refresh Collection to review the product.'); }
        } catch (failure) {
            if (!current()) return;
            if (failure.status >= 400 && failure.status < 500 && ![408,429].includes(failure.status)) pendingCommand = null;
            if (failure.status === 409) stale = true;
            await refreshDeniedAccess(failure); if (!current()) return;
            setError(error, failure.status === 409 ? 'The product, post or this save request changed. Refresh, review the current files and choose again.' : failure);
            status.textContent = pendingCommand ? 'The save result is not confirmed. Retry here to check this save. If you close, review the destination gallery before starting another selection.' : 'Nothing was added by this request. Review your selection or refresh before trying again.';
        } finally { saving = false; if (current()) { buttonBusy(submit, false); sync(); } }
    };
    renderPost(); load(); return close;
}
