import {shopApi} from './api.mjs';
import {$, $$, escape, assetUrl, safeUrl, mediaTile, setError, toast, buttonBusy, enableImageFallback} from './dom.mjs';
import {canEditShop, requireShopEdit} from './permissions.mjs';
import {orderedSourceMedia, sourceMediaPreview} from './source-media.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const quantity = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const recoveryKey = (context, sourceId) => `rd-source-dress-v1:${context.accountId}:${context.shop?.id}:${sourceId}`;
const definitiveRejections = new Set(['invalid_fields','invalid_json','unsupported_content_type','request_too_large','invalid_source_selection','invalid_version','invalid_field','invalid_source_cover','image_required','source_gallery_limit','source_product_limit','product_limit','version_conflict','source_create_request_conflict']);
const storageMessage = 'This browser could not keep safe recovery for a new dress. Check site storage, then refresh this dialog before creating it.';

export function hasPendingSourceDress(context, sourceId) {
    try { return Boolean(sessionStorage.getItem(recoveryKey(context, sourceId))); } catch { return false; }
}

function validCommand(command) {
    return command && !Array.isArray(command) && Object.keys(command).length === 5 &&
        ['title','expectedSourceVersion','assetIds','coverAssetId','requestId'].every(key => Object.hasOwn(command,key)) &&
        typeof command.title === 'string' && command.title.trim().length > 0 && command.title.length <= 180 && !/[\u0000-\u001f\u007f]/.test(command.title) &&
        Number.isSafeInteger(command.expectedSourceVersion) && command.expectedSourceVersion > 0 &&
        Array.isArray(command.assetIds) && command.assetIds.length > 0 && command.assetIds.length <= 36 && command.assetIds.every(id => UUID.test(id)) &&
        new Set(command.assetIds).size === command.assetIds.length && UUID.test(command.coverAssetId) && command.assetIds.includes(command.coverAssetId) && UUID.test(command.requestId);
}

/** A deliberately new private dress uses a durable tab-local command, never an automatic opening write. */
export function openSourceDress(source, context, onSaved, {sourcesPath = 'sources', isOriginCurrent = () => true} = {}) {
    if (!canEditShop(context)) return () => {};
    const shop = {id:context.shop.id}, accountId = context.accountId, key = recoveryKey(context,source.id), opener = document.activeElement;
    const controller = new AbortController(), dialog = document.createElement('dialog');
    let disposed = false, loading = false, saving = false, stale = true, storageHealthy = true;
    let currentSource = source, files = [], selection = new Set(), coverId = '', pendingCommand = null;
    const current = () => !disposed && dialog.isConnected && context.shop?.id === shop.id && context.accountId === accountId && isOriginCurrent();
    dialog.id = 'source-dress-dialog'; dialog.className = 'small-dialog source-attachment-dialog source-dress-dialog';
    dialog.setAttribute('aria-labelledby','source-dress-heading');
    dialog.innerHTML = `<form id="source-dress-form"><header class="dialog-header"><h2 id="source-dress-heading">Create a private dress</h2><button type="button" class="icon-button" data-close-source-dress aria-label="Close new dress selection">×</button></header><div class="dialog-body"><section class="source-attachment-post" aria-label="Saved Instagram post"><strong>This saved post</strong><p id="source-dress-caption"></p><a id="source-dress-original" class="quiet-link" target="_blank" rel="noopener noreferrer" hidden>Original post</a></section><label class="field">Dress title<input id="source-dress-title" name="title" required maxlength="180" autocomplete="off" placeholder="e.g. Rose pink bridal lehenga"></label><p id="source-dress-existing" class="helper"></p><div class="source-attachment-selection-tools"><strong>Files for this dress</strong><div><button type="button" class="quiet-link" id="source-dress-select-all" disabled>Select all</button><button type="button" class="quiet-link" id="source-dress-select-none" disabled>Select none</button></div></div><p class="helper">Select the views for one dress in saved post order, then choose a selected photo as its cover. Nothing is published.</p><p id="source-dress-summary" class="helper" role="status">Checking saved files…</p><fieldset id="source-dress-files" class="source-attachment-media" disabled><legend class="visually-hidden">Choose files and a photo cover</legend></fieldset><section id="source-dress-cover-preview" class="source-dress-cover-preview" aria-label="Selected dress cover"><p class="helper">Choose a selected photo as the cover.</p></section><p id="source-dress-status" class="helper" role="status">Checking this saved post…</p><p id="source-dress-error" class="form-error" role="alert" hidden></p><button type="button" class="quiet-link" data-refresh-source-dress>Refresh saved post</button><a id="source-dress-review-collection" class="quiet-link">Review dresses in Collection</a></div><footer class="dialog-footer"><p id="source-dress-confirm-summary" class="helper" role="status"></p><a id="source-dress-confirm-original" class="source-dress-confirm-original" target="_blank" rel="noopener noreferrer" hidden></a><div class="action-row"><button type="button" class="button secondary" data-cancel-source-dress>Cancel</button><button type="submit" class="button primary" id="save-source-dress" disabled>Create private dress</button></div></footer></form>`;
    document.body.append(dialog); dialog.showModal();
    const form = $('#source-dress-form',dialog), title = $('#source-dress-title',dialog), submit = $('#save-source-dress',dialog);
    const mediaRoot = $('#source-dress-files',dialog), error = $('#source-dress-error',dialog), status = $('#source-dress-status',dialog), refresh = $('[data-refresh-source-dress]',dialog);
    $('#source-dress-review-collection',dialog).href = '/v2/seller/' + encodeURIComponent(context.shop.slug) + '?view=collection';
    const selectedFiles = () => files.filter(asset => selection.has(asset.id));
    const readRecovery = () => {
        if (!UUID.test(accountId || '') || !UUID.test(shop.id || '') || !UUID.test(source.id || '')) throw Error(storageMessage);
        const raw = sessionStorage.getItem(key); if (!raw) return null;
        if (raw.length > 10000) throw Error('The saved dress recovery information could not be read safely. Review Collection before creating another dress.');
        let record; try { record = JSON.parse(raw); } catch { throw Error('The saved dress recovery information could not be read safely. Review Collection before creating another dress.'); }
        if (!record || Object.keys(record).length !== 5 || record.version !== 1 || record.accountId !== accountId || record.shopId !== shop.id || record.sourceId !== source.id || !validCommand(record.command))
            throw Error('The saved dress recovery information could not be read safely. Review Collection before creating another dress.');
        return record.command;
    };
    const persistCommand = command => {
        const raw = JSON.stringify({version:1,accountId,shopId:shop.id,sourceId:source.id,command});
        try { sessionStorage.setItem(key,raw); if (sessionStorage.getItem(key) !== raw) throw Error(); }
        catch { storageHealthy = false; throw Error(storageMessage + ' Nothing was sent.'); }
    };
    const clearRecovery = () => {
        try { sessionStorage.removeItem(key); return !sessionStorage.getItem(key); } catch { return false; }
    };
    const choiceIssue = () => {
        const selected = selectedFiles();
        if (!title.value.trim()) return 'Enter a title for this dress.';
        if (!selected.length) return 'Choose the saved photos and videos for this dress.';
        if (selected.length > 36 || selected.filter(asset=>asset.kind==='photo').length > 24 || selected.filter(asset=>asset.kind==='video').length > 12) return 'Choose up to 24 photos and 12 videos for one dress.';
        if (!selected.some(asset=>asset.kind==='photo')) return 'Choose at least one usable photo. A video alone cannot cover a new dress.';
        if (!selected.some(asset=>asset.id===coverId && asset.kind==='photo')) return 'Choose a selected photo as this dress’s cover.';
        return '';
    };
    const sync = () => {
        if (!current()) return;
        const frozen = loading || saving || Boolean(pendingCommand) || !storageHealthy || !canEditShop(context);
        title.disabled = frozen; mediaRoot.disabled = frozen || stale; refresh.disabled = loading || saving;
        $('#source-dress-select-all',dialog).disabled = frozen || stale || !files.length;
        $('#source-dress-select-none',dialog).disabled = frozen || stale || !selection.size;
        for (const button of $$('[data-close-source-dress],[data-cancel-source-dress]',dialog)) button.disabled = saving;
        for (const input of $$('[data-source-dress-asset]',dialog)) input.checked = selection.has(input.dataset.sourceDressAsset);
        for (const input of $$('[data-source-dress-cover]',dialog)) { input.checked = input.dataset.sourceDressCover === coverId; input.disabled = frozen || stale || !selection.has(input.dataset.sourceDressCover); }
        const count = pendingCommand ? pendingCommand.assetIds.length : selectedFiles().length;
        $('#source-dress-summary',dialog).textContent = pendingCommand ? `${quantity(count,'file')} in the original save. Retry checks the same dress without restoring later removals.` : `${quantity(count,'file')} selected · saved post order.`;
        const coverNumber = files.findIndex(asset=>asset.id===coverId) + 1, coverLabel = coverNumber ? 'cover: file ' + coverNumber : pendingCommand ? 'cover: original saved photo' : 'choose a cover';
        $('#source-dress-confirm-summary',dialog).textContent = `${pendingCommand ? 'Check saved dress' : 'New private dress'}: ${pendingCommand?.title || title.value.trim() || 'enter a title'} · ${quantity(count,'file')} · ${coverLabel}`;
        submit.disabled = loading || saving || !storageHealthy || !canEditShop(context) || (!pendingCommand && (stale || Boolean(choiceIssue())));
        if (!saving) submit.textContent = pendingCommand ? 'Retry this save' : 'Create private dress';
    };
    const renderPost = () => {
        $('#source-dress-caption',dialog).textContent = currentSource.caption || 'Saved Instagram post';
        const url = safeUrl(currentSource.url), link = $('#source-dress-original',dialog), compact = $('#source-dress-confirm-original',dialog);
        const shortcode = url ? new URL(url).pathname.match(/^\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)\/?$/)?.[1] : '';
        for (const node of [link,compact]) { node.hidden = !url; if (url) node.href = url; else node.removeAttribute('href'); }
        link.textContent = url; compact.textContent = shortcode ? 'From Instagram post ' + shortcode : 'Review original post';
        const linked = currentSource.productIds?.length || 0;
        $('#source-dress-existing',dialog).textContent = pendingCommand ? 'An earlier creation save needs checking. No new dress is created when this dialog opens.' : linked ? `${quantity(linked,'dress')} already linked. This deliberate selection creates a separate private draft; earlier dresses stay saved.` : 'This selection creates one private draft. The quick Create product action remains available for the whole post.';
    };
    const renderCover = () => {
        const preview = $('#source-dress-cover-preview',dialog), cover = files.find(asset=>asset.id===coverId && asset.kind==='photo' && selection.has(asset.id));
        preview.innerHTML = cover ? mediaTile(cover) + '<p class="helper">Chosen cover for this private dress</p>' : `<p class="helper">${pendingCommand ? 'The original chosen cover is not available in this current post view. Retry checks the saved dress without restoring media.' : 'Choose a selected photo as the cover.'}</p>`;
        const image = $('img',preview); if (image) image.alt = 'Selected cover for ' + (pendingCommand?.title || title.value.trim() || 'this private dress');
        enableImageFallback(preview);
    };
    const renderFiles = () => {
        for (const video of $$('video',mediaRoot)) video.pause();
        mediaRoot.innerHTML = '<legend class="visually-hidden">Choose files and a photo cover</legend>' + files.map((asset,index)=>`<article class="source-attachment-file">${sourceMediaPreview(asset,index)}<label class="source-attachment-file-choice"><input type="checkbox" data-source-dress-asset="${escape(asset.id)}" ${selection.has(asset.id)?'checked':''}><span>File ${index+1} · ${asset.kind==='video'?'Video':asset.sourceSelection==='seller_selected'?'Seller-selected photo':'Photo'}</span></label>${asset.kind==='photo'?`<label class="source-dress-cover-choice"><input type="radio" name="coverAssetId" data-source-dress-cover="${escape(asset.id)}" value="${escape(asset.id)}" ${coverId===asset.id?'checked':''}><span>Use as cover</span></label>`:''}</article>`).join('');
        enableImageFallback(mediaRoot); renderCover(); sync();
    };
    const close = ({force=false}={}) => {
        if (saving && !force) { toast('Wait for this dress save to finish.'); return; }
        if (disposed) return; disposed = true; controller.abort();
        for (const video of $$('video',dialog)) video.pause(); dialog.close(); dialog.remove(); if (opener?.isConnected) opener.focus({preventScroll:true});
    };
    const refreshDeniedAccess = async failure => {
        if (![403,404].includes(failure.status) || !current()) return;
        await context.refreshShop().catch(()=>{});
        if (context.shop?.id===shop.id && context.accountId===accountId && isOriginCurrent() && !canEditShop(context)) { close({force:true}); await context.refresh().catch(()=>{}); }
    };
    const load = async () => {
        if (!current() || loading || saving) return;
        loading = true; stale = true; setError(error,''); status.textContent = 'Checking this saved post…'; sync();
        try {
            const stored = readRecovery(); storageHealthy = true;
            if (stored) { pendingCommand = stored; title.value = stored.title; selection = new Set(stored.assetIds); coverId = stored.coverAssetId; }
            if (!await requireShopEdit(context) || !current()) { if (current()) setError(error,'Your editing access could not be checked. Refresh to try again.'); return; }
            const data = await shopApi(shop,sourcesPath,{signal:controller.signal}); if (!current()) return;
            const found = (data.sources||[]).find(item=>item.id===source.id); if (!found) throw Error('This post is no longer on the displayed page. Close this dialog and refresh Imports.');
            currentSource = found; files = orderedSourceMedia(found);
            if (!pendingCommand) { const eligible = new Set(files.map(asset=>asset.id)); const removed = [...selection].some(id=>!eligible.has(id)); selection = new Set([...selection].filter(id=>eligible.has(id))); if (!selection.has(coverId)) coverId=''; if (removed) setError(error,'A selected file is no longer available. Review the remaining views and choose a cover again.'); }
            stale = false; renderPost(); renderFiles();
            status.textContent = pendingCommand ? 'Retry the original save to open the same dress. This recovery is kept in this browser tab, including after a reload. No new dress is created by opening or refreshing.' : 'Choose one dress’s files, title and cover, then create its private draft.';
        } catch (failure) {
            if (!pendingCommand) { try { readRecovery(); } catch { storageHealthy=false; } }
            await refreshDeniedAccess(failure); if (current()) { renderPost(); renderCover(); setError(error,failure); status.textContent=pendingCommand?'The original save is still retained. Retry it here when your connection and access are available.':'Nothing was created. Refresh to try again.'; }
        } finally { loading=false; sync(); }
    };
    title.oninput = () => { setError(error,''); sync(); };
    mediaRoot.onchange = event => {
        if (!current() || loading || saving || stale || pendingCommand) return;
        const checkbox=event.target.closest('[data-source-dress-asset]'), radio=event.target.closest('[data-source-dress-cover]');
        if (checkbox) { if (checkbox.checked) selection.add(checkbox.dataset.sourceDressAsset); else { selection.delete(checkbox.dataset.sourceDressAsset); if (coverId===checkbox.dataset.sourceDressAsset) coverId=''; } }
        if (radio && selection.has(radio.dataset.sourceDressCover)) coverId=radio.dataset.sourceDressCover;
        renderCover(); setError(error,''); sync();
    };
    $('#source-dress-select-all',dialog).onclick=()=>{if(!current()||loading||saving||stale||pendingCommand)return;selection=new Set(files.map(asset=>asset.id));setError(error,'');renderCover();sync();};
    $('#source-dress-select-none',dialog).onclick=()=>{if(!current()||loading||saving||stale||pendingCommand)return;selection.clear();coverId='';setError(error,'');renderCover();sync();};
    for(const button of $$('[data-close-source-dress],[data-cancel-source-dress]',dialog))button.onclick=()=>close();
    dialog.addEventListener('cancel',event=>{event.preventDefault();close();});refresh.onclick=load;
    form.onsubmit=async event=>{
        event.preventDefault();if(!current()||saving||loading||submit.disabled||!form.reportValidity())return;
        const command=pendingCommand||{title:title.value.trim(),expectedSourceVersion:currentSource.version,assetIds:selectedFiles().map(asset=>asset.id),coverAssetId:coverId,requestId:crypto.randomUUID()};
        saving=true;buttonBusy(submit,true,pendingCommand?'Checking this dress…':'Creating private dress…');setError(error,'');sync();
        try{
            if(!await requireShopEdit(context)||!current()){if(current())setError(error,'Your editing access could not be checked. Try again.');return;}
            persistCommand(command);pendingCommand=command;
            const result=await shopApi(shop,'sources/'+encodeURIComponent(source.id)+'/product',{method:'POST',data:command});if(!current())return;
            if(result.requestId!==command.requestId||!UUID.test(result.product?.id||''))throw Error('The dress save acknowledgement could not be verified. Retry this same save.');
            const cleared=clearRecovery();saving=false;close();
            try{await onSaved(result);}catch{toast('The private dress was saved. Open Collection to review it.');}
            if(!cleared)toast('The dress is saved. Its recovery record could not be cleared; reopening this post will check the same save again.');
        }catch(failure){
            if(!current())return;
            if(definitiveRejections.has(failure.code)){if(clearRecovery())pendingCommand=null;else storageHealthy=false;}
            if(failure.status===409)stale=true;
            await refreshDeniedAccess(failure);if(!current())return;
            setError(error,failure.status===409?'The post or this creation request changed. Refresh and review before starting a new selection.':failure);
            status.textContent=pendingCommand?'The save result is not confirmed. Retry the same save here or reopen this post in this tab after a reload. Review Collection before intentionally starting a different dress.':'Nothing was created by this request. Review the details or refresh before trying again.';
        }finally{saving=false;if(current()){buttonBusy(submit,false);sync();}}
    };
    renderPost(); load(); return close;
}
