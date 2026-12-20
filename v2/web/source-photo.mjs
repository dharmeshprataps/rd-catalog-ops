import {shopApi, uploadAsset} from './api.mjs';
import {$, $$, escape, assetUrl, safeUrl, setError, buttonBusy, toast, date} from './dom.mjs';
import {canEditShop, requireShopEdit} from './permissions.mjs';

const photoReady = asset => asset?.kind === 'photo' && asset.validationStatus === 'ready' && Boolean(assetUrl(asset));
const supportedPhoto = file => file && file.size > 0 && file.size <= 8 * 1024 * 1024 &&
    (['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.type && /\.(jpe?g|png|webp)$/i.test(file.name));

/** An explicit seller choice supplements a saved post; it is never claimed as captured Instagram media. */
export function openSourcePhoto(source, context, {sourcesPath = 'sources', isOriginCurrent = () => true, onSaved} = {}) {
    if (!canEditShop(context)) return () => {};
    const shop = {id: context.shop.id}, accountId = context.accountId, opener = document.activeElement;
    const dialog = document.createElement('dialog'), controller = new AbortController();
    let disposed = false, loading = false, saving = false, stale = true, photos = [], currentSource = source;
    let selectedId = '', localFile = null, localUrl = '', uploadedAsset = null, previewValid = false, submittedChoice = null;
    const current = () => !disposed && dialog.isConnected && context.shop?.id === shop.id && context.accountId === accountId && isOriginCurrent();
    dialog.id = 'source-photo-dialog'; dialog.className = 'small-dialog source-photo-dialog';
    dialog.setAttribute('aria-labelledby', 'source-photo-heading');
    dialog.innerHTML = `<form id="source-photo-form"><header class="dialog-header"><h2 id="source-photo-heading">Add a clean photo</h2><button type="button" class="icon-button" data-close-source-photo aria-label="Close clean photo selection">×</button></header><div class="dialog-body"><section class="source-photo-post" aria-label="Saved Instagram post"><strong>This saved post</strong><p id="source-photo-caption"></p><a id="source-photo-original" class="quiet-link" target="_blank" rel="noopener noreferrer" hidden>Open original post</a></section><p class="helper">Choose a photo of the same product. It will be labelled as seller-selected; existing products, galleries and your live website stay unchanged.</p><fieldset id="source-photo-fields" disabled><legend>Choose one photo</legend><p id="source-photo-empty" class="helper" hidden>No usable saved photos yet. Choose an original file below.</p><div id="source-photo-choices" class="source-photo-choices" role="group" aria-label="Saved photos"></div><label class="field source-photo-upload">Or choose an original photo<input id="source-photo-file" type="file" accept="image/jpeg,image/png,image/webp"><small>JPEG, PNG or WebP · up to 8 MB. Choosing a file only previews it.</small></label><figure id="source-photo-preview" class="source-photo-preview" hidden></figure><p id="source-photo-confirm-post" class="source-photo-confirm-post"><strong>Photo for this post</strong><a id="source-photo-confirm-original" target="_blank" rel="noopener noreferrer" hidden></a><span id="source-photo-confirm-caption"></span></p><label class="source-photo-confirm"><input id="source-photo-confirm" type="checkbox" required><span>I confirm this photo shows the product in this post.</span></label></fieldset><p id="source-photo-status" class="helper" role="status">Checking the saved post and photos…</p><p id="source-photo-error" class="form-error" role="alert" hidden></p><button type="button" class="quiet-link" data-refresh-source-photo>Refresh saved photos and post</button></div><footer class="dialog-footer"><button type="button" class="button secondary" data-close-source-photo>Cancel</button><button type="submit" class="button primary" id="save-source-photo" disabled>Add photo to this post</button></footer></form>`;
    document.body.append(dialog); dialog.showModal();
    const form = $('#source-photo-form', dialog), fields = $('#source-photo-fields', dialog), choices = $('#source-photo-choices', dialog);
    const fileInput = $('#source-photo-file', dialog), confirm = $('#source-photo-confirm', dialog), preview = $('#source-photo-preview', dialog);
    const status = $('#source-photo-status', dialog), error = $('#source-photo-error', dialog), submit = $('#save-source-photo', dialog), refresh = $('[data-refresh-source-photo]', dialog);
    const updatePost = () => {
        $('#source-photo-caption', dialog).textContent = currentSource.caption || 'Saved Instagram post';
        const link = $('#source-photo-original', dialog), url = safeUrl(currentSource.url);
        link.hidden = !url; if (url) { link.href = url; link.textContent = url; } else link.removeAttribute('href');
        const compactLink = $('#source-photo-confirm-original', dialog);
        const shortcode = url ? new URL(url).pathname.match(/^\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)\/?$/)?.[1] : '';
        compactLink.hidden = !url;
        if (url) { compactLink.href = url; compactLink.textContent = shortcode ? 'Instagram post ' + shortcode : 'Open original post'; } else compactLink.removeAttribute('href');
        const caption = (currentSource.caption || '').replace(/\s+/g, ' ').trim();
        $('#source-photo-confirm-caption', dialog).textContent = caption ? caption.slice(0, 90) + (caption.length > 90 ? '…' : '') : 'Saved Instagram post';
    };
    const selectedAsset = () => uploadedAsset || photos.find(asset => asset.id === selectedId);
    const sync = () => {
        if (!current()) return;
        const busy = loading || saving;
        fields.disabled = busy || stale || !canEditShop(context);
        refresh.disabled = busy;
        submit.disabled = busy || stale || !canEditShop(context) || !previewValid || !confirm.checked || !(localFile || selectedAsset());
        for (const button of $$('[data-close-source-photo]', dialog)) button.disabled = saving;
        for (const radio of $$('[data-source-photo-choice]', dialog)) radio.checked = !localFile && !uploadedAsset && radio.dataset.sourcePhotoChoice === selectedId;
    };
    const clearLocal = () => { if (localUrl) URL.revokeObjectURL(localUrl); localUrl = ''; localFile = null; uploadedAsset = null; fileInput.value = ''; };
    const showPreview = () => {
        previewValid = false; preview.replaceChildren();
        const asset = selectedAsset(), url = localFile ? localUrl : assetUrl(asset);
        preview.hidden = !url;
        if (url) {
            const image = document.createElement('img'), caption = document.createElement('figcaption');
            image.alt = 'Photo selected by the seller for this saved post';
            caption.textContent = localFile ? localFile.name + ' · not uploaded yet' : 'Seller-selected photo';
            image.onload = () => { if (current() && preview.contains(image)) { previewValid = true; sync(); } };
            image.onerror = () => { if (current() && preview.contains(image)) { previewValid = false; setError(error, 'This photo could not be displayed. Choose another photo or refresh to try again.'); sync(); } };
            preview.append(image, caption); image.src = url;
        }
        sync();
    };
    const close = ({force = false} = {}) => {
        if (saving && !force) { toast('Wait for the current photo save to finish.'); return; }
        if (disposed) return;
        disposed = true; controller.abort(); clearLocal(); dialog.close(); dialog.remove();
        if (opener?.isConnected) opener.focus({preventScroll: true});
    };
    const finish = async result => {
        saving = false; close();
        try { await onSaved?.(result); } catch { toast('Your photo was linked. Refresh Imports to review it.'); }
    };
    // An acknowledged GET can reconcile the exact confirmed choice after a lost POST response.
    const confirmedSelection = found => submittedChoice && found.suppliedPhoto?.provenance === 'seller_selected' &&
        found.suppliedPhoto.assetId === submittedChoice.assetId && (found.photos || []).some(asset => asset.id === submittedChoice.assetId && photoReady(asset));
    const refreshDeniedAccess = async failure => {
        if (![403, 404].includes(failure.status) || !current()) return;
        stale = true; confirm.checked = false;
        await context.refreshShop().catch(() => {});
        if (current() && !canEditShop(context)) close({force:true});
    };
    const read = async () => {
        const [sourceData, assetData] = await Promise.all([
            shopApi(shop, sourcesPath, {signal: controller.signal}),
            shopApi(shop, 'assets', {signal: controller.signal})
        ]);
        const found = (sourceData.sources || []).find(item => item.id === source.id);
        if (!found) throw Error('This post is no longer on the displayed page. Close this dialog and refresh Imports.');
        return {source: found, photos: (assetData.assets || []).filter(photoReady)};
    };
    const load = async () => {
        if (!current() || loading || saving) return;
        loading = true; stale = true; confirm.checked = false; setError(error, ''); status.textContent = 'Checking the saved post and photos…'; sync();
        try {
            if (!await requireShopEdit(context) || !current()) { if (current()) setError(error, 'Your editing access could not be checked. Refresh to try again.'); return; }
            const data = await read(); if (!current()) return;
            if (confirmedSelection(data.source)) { await finish({source:data.source,reused:true}); return; }
            currentSource = data.source; photos = data.photos; updatePost();
            if (uploadedAsset && !photos.some(asset => asset.id === uploadedAsset.id)) uploadedAsset = null;
            if (selectedId && !photos.some(asset => asset.id === selectedId)) selectedId = '';
            choices.innerHTML = photos.map((asset, index) => `<label class="source-photo-choice"><input type="radio" name="savedPhoto" value="${escape(asset.id)}" data-source-photo-choice="${escape(asset.id)}"><img src="${escape(assetUrl(asset))}" alt="Saved photo ${index + 1}" loading="lazy"><span>Photo ${index + 1}${asset.width && asset.height ? ' · ' + Number(asset.width) + ' × ' + Number(asset.height) : ''}${date(asset.createdAt) ? '<small>' + escape(date(asset.createdAt)) + '</small>' : ''}</span></label>`).join('');
            $('#source-photo-empty', dialog).hidden = photos.length > 0;
            stale = Boolean(currentSource.photos?.length);
            status.textContent = stale ? 'This post already has a usable photo. Close this dialog and refresh Imports to review it.' : uploadedAsset ? 'Your uploaded photo is saved to Media. Review it and confirm to link it to this post.' : 'Review the photo and saved post, then confirm they show the same product.';
            showPreview();
        } catch (failure) { await refreshDeniedAccess(failure); if (current()) { setError(error, failure); status.textContent = 'Nothing was linked. Refresh to try again.'; } }
        finally { loading = false; sync(); }
    };
    choices.onchange = event => {
        const radio = event.target.closest('[data-source-photo-choice]'); if (!radio || saving || loading || stale || !current()) return;
        clearLocal(); submittedChoice = null; selectedId = radio.dataset.sourcePhotoChoice; confirm.checked = false; setError(error, '');
        status.textContent = 'Review this photo and the saved post before confirming.'; showPreview();
    };
    fileInput.onchange = () => {
        if (!current() || saving || loading || stale) return;
        const file = fileInput.files?.[0]; if (!file) return;
        clearLocal(); submittedChoice = null; selectedId = ''; confirm.checked = false;
        if (!supportedPhoto(file)) { showPreview(); setError(error, 'Choose a JPEG, PNG or WebP original photo up to 8 MB.'); status.textContent = 'No photo is selected. Choose a supported original or saved photo.'; return; }
        localFile = file; localUrl = URL.createObjectURL(file); setError(error, '');
        status.textContent = 'This file has not been uploaded. Confirm below to upload it and link it to this post.'; showPreview();
    };
    confirm.onchange = sync;
    for (const button of $$('[data-close-source-photo]', dialog)) button.onclick = () => close();
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); }); refresh.onclick = load;
    form.onsubmit = async event => {
        event.preventDefault(); if (!current() || loading || saving || stale || submit.disabled || !form.reportValidity()) return;
        saving = true; buttonBusy(submit, true, localFile ? 'Uploading and linking…' : 'Linking photo…'); setError(error, ''); sync();
        try {
            if (!await requireShopEdit(context) || !current()) { if (current()) setError(error, 'Your editing access could not be checked. Refresh to try again.'); return; }
            const latest = await read(); if (!current()) return;
            if (confirmedSelection(latest.source)) { await finish({source:latest.source,reused:true}); return; }
            if (latest.source.version !== currentSource.version) { stale = true; confirm.checked = false; throw Error('This saved post changed. Refresh, review its current details and confirm again.'); }
            if (latest.source.photos?.length) { stale = true; confirm.checked = false; throw Error('This post now has a usable photo. Close this dialog and refresh Imports to review it.'); }
            if (!localFile && !latest.photos.some(asset => asset.id === selectedAsset()?.id)) { stale = true; confirm.checked = false; throw Error('This photo is no longer available. Refresh and choose a usable photo.'); }
            if (localFile && !uploadedAsset) {
                const asset = await uploadAsset(shop, localFile); if (!current()) return;
                if (!photoReady(asset)) throw Error('This file was not saved as a usable photo. Choose a different original.');
                uploadedAsset = asset; localFile = null; if (localUrl) URL.revokeObjectURL(localUrl); localUrl = ''; fileInput.value = '';
                photos = [asset, ...photos.filter(item => item.id !== asset.id)]; showPreview();
                status.textContent = 'Photo saved to Media. Linking it to this post…';
            }
            if (!current()) return;
            submittedChoice = {assetId:selectedAsset().id, expectedSourceVersion:currentSource.version, confirmed:true};
            const result = await shopApi(shop, 'sources/' + encodeURIComponent(source.id) + '/photo', {method: 'POST', data: submittedChoice});
            if (!current()) return;
            await finish(result);
        } catch (failure) {
            await refreshDeniedAccess(failure);
            if (current()) {
                if (failure.status === 409) { stale = true; confirm.checked = false; }
                setError(error, failure);
                status.textContent = uploadedAsset ? 'Photo saved to Media. Linking was not confirmed. Retry with the same photo, or refresh if the post changed.' : 'Photo linking was not confirmed. You can try again or cancel.';
            }
        } finally { saving = false; if (current()) { buttonBusy(submit, false); sync(); } }
    };
    updatePost(); load(); return close;
}
