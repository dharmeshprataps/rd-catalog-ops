import {shopApi} from './api.mjs';
import {$, escape, mediaTile, safeUrl, setError, enableImageFallback, toast} from './dom.mjs';
import {canEditShop, requireShopEdit} from './permissions.mjs';

const quantity = (count, noun) => count + ' ' + noun + (count === 1 ? '' : 's');
const recoveryKey = context => 'rd-draft-merge:' + context.accountId + ':' + context.shop.id;

export function pendingDraftMerge(context) {
    try { return Boolean(sessionStorage.getItem(recoveryKey(context))); }
    catch { return false; }
}

function links(urls) {
    return urls.map(value => {
        const url = safeUrl(value);
        return url ? `<li><a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(url)}</a></li>` : '';
    }).join('');
}

function previewHtml(plan) {
    const gallery = plan.gallery.map((asset, i) => `<figure>${mediaTile(asset)}
        <figcaption>${i + 1}. ${asset.kind === 'video' ? 'Video' : 'Photo'}${asset.id === plan.coverAssetId ? ' · Cover' : ''}${asset.altText ? ' · ' + escape(asset.altText) : ''}</figcaption></figure>`).join('');
    const sourceLinks = links(plan.sources.map(source => source.url));
    const originalLinks = links(plan.reelUrls);
    return `<h3>After combining</h3><p><strong>${escape(plan.keepTitle)}</strong> keeps its title, selling details, measurements and cover. <strong>${escape(plan.duplicateTitle)}</strong> moves to Archived with its saved details and original gallery.</p>
        <h4>Resulting gallery · ${quantity(plan.gallery.length,'file')}</h4><div class="merge-gallery">${gallery || '<p>No files in the combined gallery.</p>'}</div>
        ${plan.skippedMediaCount ? `<p>${quantity(plan.skippedMediaCount,'unavailable file')} retained on the archived dress.</p>` : ''}
        <p>${quantity(plan.sources.length,'saved Instagram post')} to relink to the kept dress.</p>
        ${sourceLinks ? `<details><summary>View affected posts</summary><ul>${sourceLinks}</ul></details>` : ''}
        ${originalLinks ? `<details><summary>Original links on the kept dress</summary><ul>${originalLinks}</ul></details>` : ''}
        <p>${quantity(plan.collectionCount,'collection')} will reference the kept dress in place of the archived dress.${plan.featured ? ' The kept dress also takes its place in Featured.' : ''}</p>
        <p class="helper">Your live website stays as published.</p>`;
}

export function openDraftMerge(context, selectedKeep, syncRecovery) {
    const accountId = context.accountId, shop = {id:context.shop.id}, key = recoveryKey(context);
    const opener = document.activeElement, dialog = document.createElement('dialog');
    let plan = null, pending = null, busy = false;
    try {
        pending = JSON.parse(sessionStorage.getItem(key));
        if (pending && !['commandId','previewToken','keepId','duplicateId'].every(k => typeof pending[k] === 'string' && pending[k])) throw Error();
    } catch { toast('This tab cannot read its saved combination. Check browser storage before continuing.'); return; }

    const keepId = pending?.keepId || selectedKeep?.id;
    if (!keepId || !canEditShop(context)) return;
    const keep = context.products.find(product => product.id === keepId);
    const candidates = context.products.filter(p => p.id !== keepId && p.status === 'draft');
    const duplicate = context.products.find(p => p.id === pending?.duplicateId);
    const title = keep?.title || 'Previously selected dress';
    const controller = new AbortController();
    dialog.id = 'draft-merge-dialog';
    dialog.className = 'small-dialog draft-merge-dialog';
    dialog.setAttribute('aria-labelledby','draft-merge-heading');
    dialog.innerHTML = `<header class="dialog-header"><h2 id="draft-merge-heading">Combine dress drafts</h2><button type="button" class="icon-button" aria-label="Close combination">×</button></header>
        <div class="dialog-body"><p>Dress to keep: <strong>${escape(title)}</strong></p>
        ${pending ? `<p>Dress to archive: <strong>${escape(duplicate?.title || 'Previously selected duplicate')}</strong></p>` :
          `<label class="field">Dress to archive<select><option value="">Choose the other draft</option>${candidates.map(p => `<option value="${escape(p.id)}">${escape(p.title)} · ${quantity(p.media.length,'file')}</option>`).join('')}</select></label>`}
        <div data-dress-pair></div><p class="helper" data-instructions></p><section data-plan aria-live="polite"></section><p class="form-error" role="alert" hidden></p></div>
        <footer class="dialog-footer"><button type="button" class="button primary" data-action></button></footer>`;
    document.body.append(dialog);
    dialog.showModal();
    const current = () => dialog.isConnected && context.shop?.id === shop.id && context.accountId === accountId;
    const action = $('[data-action]',dialog), select = $('select',dialog), error = $('.form-error',dialog), result = $('[data-plan]',dialog);
    const sync = () => {
        if (select) select.disabled = busy || Boolean(pending);
        action.disabled = busy || (!pending && !select?.value);
        action.textContent = busy ? 'Checking…' : pending ? 'Retry same combination' : plan ? 'Confirm combination' : 'Preview combination';
        $('[data-instructions]',dialog).textContent = pending ? 'A previous combination needs checking. Retry to retrieve its result or complete the original request.' : 'Only drafts that have never been published can be combined.';
    };
    const showPair = () => {
        const other = context.products.find(p => p.id === (pending?.duplicateId || select?.value));
        const pair = $('[data-dress-pair]',dialog);
        if (!other) { pair.replaceChildren(); return; }
        pair.innerHTML = [[keep,'Keep'],[other,'Archive']].filter(([p]) => p).map(([p,label]) => {
            const cover = p.media.find(asset => asset.id === p.coverAssetId);
            const exemplar = cover || p.media.find(asset => asset.kind === 'photo' && asset.validationStatus === 'ready');
            return `<figure>${exemplar ? mediaTile(exemplar) : '<p class="helper">No photo</p>'}<figcaption><strong>${label}</strong> · ${escape(p.title)}</figcaption></figure>`;
        }).join('');
        enableImageFallback(pair);
    };
    showPair();
    const close = () => {
        controller.abort(); dialog.close(); dialog.remove();
        if (opener?.isConnected) opener.focus({preventScroll:true});
    };
    $('.dialog-header button',dialog).onclick = () => { if (!busy) close(); };
    dialog.oncancel = event => { event.preventDefault(); if (!busy) close(); };
    if (select) select.onchange = () => { plan = null; result.replaceChildren(); setError(error,''); showPair(); sync(); };
    action.onclick = async () => {
        if (!current() || action.disabled) return;
        busy = true; sync(); setError(error,'');
        let commandSent = false;
        try {
            if (!await requireShopEdit(context) || !current()) return;
            if (!plan && !pending) {
                const {preview} = await shopApi(shop,'product-merges/preview',{method:'POST',signal:controller.signal,data:{keepId,duplicateId:select.value}});
                if (!current()) return;
                if (preview?.keepId !== keepId || preview.duplicateId !== select.value || !preview.previewToken) throw Error('The preview could not be verified. Try again.');
                result.innerHTML = previewHtml(preview);
                enableImageFallback(result); plan = preview;
                result.scrollIntoView({block:'nearest'});
                return;
            }
            const command = pending || {keepId,duplicateId:plan.duplicateId,previewToken:plan.previewToken,commandId:crypto.randomUUID()};
            const record = JSON.stringify(command);
            try {
                sessionStorage.setItem(key,record);
                if (sessionStorage.getItem(key) !== record) throw Error();
            } catch {
                throw Error('This browser could not save the details needed to retry safely. Enable tab storage and try again.');
            }
            pending = command; syncRecovery(); commandSent = true;
            const saved = await shopApi(shop,'product-merges',{method:'POST',signal:controller.signal,data:command});
            if (!current()) return;
            if (saved.keepId !== keepId || saved.duplicateId !== command.duplicateId) throw Error('The saved combination could not be verified.');
            sessionStorage.removeItem(key); syncRecovery(); close();
            toast('Combination saved. The other dress is in Archived.');
            await context.refresh();
        } catch (failure) {
            if (!current()) return;
            if (commandSent && [400,409,422].includes(failure.status)) {
                sessionStorage.removeItem(key); pending = null; syncRecovery(); plan = null; result.replaceChildren();
                if (!select) { close(); toast(failure.message + ' Reopen the draft to review a fresh combination.'); await context.refresh(); return; }
            }
            setError(error,failure);
        } finally { busy = false; if (current()) sync(); }
    };
    sync();
    return close;
}
