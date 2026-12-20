import {shopApi} from './api.mjs';
import {escape} from './dom.mjs';

function changeList(items, label, group) {
    const heading = label + ' (' + items.length + ')';
    if (!items.length) return '<p data-publication-' + group + '>' + heading + '</p>';
    return `<details data-publication-${group}${items.length <= 6 ? ' open' : ''}>
        <summary>${heading}</summary>
        <ul>${items.map(item => '<li>' + escape(item.title) + '</li>').join('')}</ul>
    </details>`;
}

function comparisonHtml(changes) {
    const {added, removed, publishedRevision, candidateCount, blockedProductCount} = changes;
    const blocked = blockedProductCount > 0 || candidateCount === 0;
    const first = publishedRevision === null;
    let note = '';
    if (blockedProductCount) {
        note = `<p class="soft-note">Your live listings stay as they are until you can publish. ${blockedProductCount} ${blockedProductCount === 1 ? 'dress needs' : 'dresses need'} a title or a usable photo cover. Resolve this in the publication checklist, then check the comparison again.</p>`;
    } else if (!candidateCount) {
        note = '<p class="soft-note">Mark at least one dress ready for the website before publishing.</p>';
    }
    if (!first && !added.length && !removed.length) {
        return note + '<p><strong>Same dresses</strong></p><p class="helper">Photos, descriptions, prices or the website appearance may still change.</p>';
    }
    if (first) note += '<p class="helper">First publication. Your shop has no live dress listings yet.</p>';
    return note + '<div class="publication-change-lists">'
        + changeList(added, blocked ? 'Would appear' : 'Will appear', 'added')
        + changeList(removed, blocked ? 'Would be removed' : 'Will be removed', 'removed') + '</div>';
}

export function mountPublicationChanges(host, context) {
    const shop = {id: context.shop.id};
    host.innerHTML = `<h2 id="publication-changes-title">Dresses in your next publication</h2>
        <div data-comparison-result aria-live="polite"></div>
        <button type="button" class="quiet-link">Refresh comparison</button>`;
    const result = host.querySelector('[data-comparison-result]');
    const button = host.querySelector('button');
    let controller;
    let version = null;
    const refresh = async () => {
        controller?.abort();
        const request = new AbortController();
        controller = request;
        result.innerHTML = '<p class="helper">Checking the saved dresses…</p>';
        button.disabled = true;
        try {
            const {changes} = await shopApi(shop, 'publication-changes', {signal:request.signal});
            if (request.signal.aborted || !host.isConnected || context.shop?.id !== shop.id) return;
            result.innerHTML = comparisonHtml(changes);
            version = changes.draftVersion;
            button.textContent = 'Refresh comparison';
        } catch (error) {
            if (request.signal.aborted || !host.isConnected || context.shop?.id !== shop.id) return;
            version = null;
            const message = error.status === 409 ? 'The shop changed during the comparison. Refresh to see the latest dresses.'
                : 'The dress comparison could not be loaded. Try again to see the saved changes.';
            result.innerHTML = '<p class="form-error" role="alert">' + message + '</p>';
            button.textContent = 'Retry comparison';
        } finally {
            if (controller === request) button.disabled = false;
        }
    };
    button.onclick = refresh;
    refresh();
    return {
        refresh,
        get version() { return version; },
        dispose() { controller?.abort(); button.onclick = null; }
    };
}
