import {isShopAddress} from '../shared/shop-address.mjs';
import {api, shopApi} from './api.mjs';
import {$, escape, icon} from './dom.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const VIEWS = ['collection', 'media', 'website', 'imports', 'settings'];
const FIELDS = ['name', 'whatsappNumber', 'add-product', 'pick-logo', 'pick-hero'];
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const quantity = (value, label) => `${count(value)} ${label}${value === 1 ? '' : 's'}`;

export function shopActionUrl(shop, action = {}) {
    if (!UUID.test(shop.id || '') || !isShopAddress(shop.slug))
        throw Error('This assigned shop could not be verified. Refresh your shops.');
    const query = new URLSearchParams({view: VIEWS.includes(action.view) ? action.view : 'collection', shopId: shop.id});
    if (UUID.test(action.productId || ''))
        query.set('edit', action.productId);
    if (FIELDS.includes(action.field))
        query.set('field', action.field);
    return '/v2/seller/' + encodeURIComponent(shop.slug) + '?' + query;
}

/** Membership directory is paged on the server; this page reads at most two setup projections at once. */
export function mountShopBoard(root, {user, onSignOut, onCreateShop}) {
    root.innerHTML = `<main id="main" class="shop-board" tabindex="-1"><header class="shop-board-header"><a class="wordmark" href="/v2/seller">rd<span>.</span>ai <small>STUDIO</small></a><div><span class="helper">${escape(user.email)}</span><button type="button" class="quiet-link" id="board-signout">Sign out</button></div></header><section class="shop-board-intro"><div><p class="eyebrow">YOUR SAVED WORKSPACES</p><h1>Your shops.</h1><p>See what is ready, continue setup and open the right collection.</p></div><div class="action-row"><button type="button" class="button secondary" id="board-refresh">Refresh</button><button type="button" class="button primary" id="board-create-shop">${icon('plus')} New shop</button></div></section><p class="helper" id="board-summary" role="status">Checking your assigned shops…</p><div class="shop-board-grid" id="shop-board-grid"></div><nav class="shop-board-pagination" aria-label="Your shops pages"><button type="button" class="button secondary" data-board-page="previous" disabled>Previous</button><span class="helper" id="board-page" aria-live="polite"></span><button type="button" class="button secondary" data-board-page="next" disabled>Next</button></nav></main>`;
    const board = $('#main', root), grid = $('#shop-board-grid', board), summary = $('#board-summary', board);
    const requestedPage = Number(new URLSearchParams(location.search).get('page'));
    let stopped = false, generation = 0, controller = null, page = Number.isSafeInteger(requestedPage) && requestedPage >= 1 && requestedPage <= 1000000 ? requestedPage : 1, totalPages = 1;
    const current = run => !stopped && board.isConnected && generation === run;
    const pagination = () => {
        $('#board-page', board).textContent = `Page ${page} of ${totalPages}`;
        $('[data-board-page="previous"]', board).disabled = page <= 1;
        $('[data-board-page="next"]', board).disabled = page >= totalPages;
    };
    const errorCard = (card, message) => { card.innerHTML = `<h2>Shop setup unavailable</h2><p>${escape(message)}</p><button type="button" class="quiet-link" data-board-refresh>Refresh your shops</button>`; };
    const renderCard = (card, shop, data) => {
        if (!data || typeof data.published !== 'boolean' || typeof data.canEdit !== 'boolean' || !Array.isArray(data.steps) || !Number.isSafeInteger(data.completedCount) || !Number.isSafeInteger(data.total) || data.total < 1 || data.completedCount < 0 || data.completedCount > data.total)
            throw Error('The shop setup could not be verified. Refresh before continuing.');
        const action = data.canEdit && data.nextAction ? data.nextAction : {view: 'collection', label: data.canEdit ? 'Manage collection' : 'View workspace'};
        const href = shopActionUrl(shop, action), workspaceHref = shopActionUrl(shop), counts = data.counts || {};
        card.dataset.shopCard = shop.id;
        card.innerHTML = `<div class="shop-board-card-top"><span class="shop-board-state ${data.published ? 'is-published' : ''}">${data.published ? 'Published' : data.publication?.ready ? 'Ready to publish' : 'Private draft'}</span><span class="helper">${data.canEdit ? 'Can edit' : 'View only'}</span></div><h2>${escape(shop.name)}</h2><p class="helper shop-board-address">${escape(shop.slug)}</p><p class="shop-board-completion">${data.completedCount} of ${data.total} setup steps complete</p><progress max="${data.total}" value="${data.completedCount}" aria-label="Setup progress for ${escape(shop.name)}"></progress><ul class="shop-board-checks">${data.steps.map(step => `<li><span class="${step.complete ? 'is-complete' : ''}">${step.complete ? icon('check') : '<span class="shop-board-step-dot" aria-hidden="true"></span>'}${escape(step.label)}</span><small>${step.complete ? 'Complete' : 'Needed'}</small></li>`).join('')}</ul><p class="helper">${quantity(counts.products, 'product')} · ${quantity(counts.readyPhotos, 'ready photo')}${count(counts.importsActive) ? ` · ${quantity(counts.importsActive, 'import')} in progress` : ''}${count(counts.importsPaused) ? ` · ${quantity(counts.importsPaused, 'import')} ${counts.importsPaused === 1 ? 'needs' : 'need'} attention` : ''}</p>${!data.canEdit ? '<p class="helper">An owner or editor can make setup changes and publish.</p>' : ''}<div class="shop-board-actions"><a class="button primary" data-shop-next="${escape(shop.id)}" href="${escape(href)}">${escape(action.label)}</a>${href === workspaceHref ? '' : `<a class="quiet-link" data-shop-workspace="${escape(shop.id)}" href="${escape(workspaceHref)}">Open workspace ${icon('chevron')}</a>`}${data.published ? `<a class="quiet-link" data-shop-public="${escape(shop.id)}" href="/v2/s/${escape(shop.slug)}" target="_blank" rel="noopener noreferrer">Open customer website ${icon('external')}</a>` : '<span class="helper">Your customer link appears after publication.</span>'}</div>`;
    };
    const refresh = async (requestedPage = page) => {
        if (stopped)
            return;
        controller?.abort();
        controller = new AbortController();
        const signal = controller.signal, run = ++generation;
        grid.innerHTML = '';
        summary.textContent = 'Checking your assigned shops…';
        $('#board-refresh', board).disabled = true;
        try {
            const directory = await api('/shops/onboarding-directory?page=' + encodeURIComponent(requestedPage), {signal});
            if (!current(run))
                return;
            if (!Array.isArray(directory.shops) || directory.shops.length > 3 || !Number.isSafeInteger(directory.page) || directory.page < 1 || !Number.isSafeInteger(directory.totalPages) || directory.totalPages < 1 || directory.page > directory.totalPages || !Number.isSafeInteger(directory.totalShops) || directory.totalShops < directory.shops.length)
                throw Error('Your assigned shops could not be verified. Refresh and try again.');
            page = directory.page;
            totalPages = directory.totalPages;
            history.replaceState(null, '', '/v2/seller?view=shops&page=' + page);
            pagination();
            summary.textContent = directory.totalShops ? `${directory.totalShops} assigned ${directory.totalShops === 1 ? 'shop' : 'shops'} · showing ${(page - 1) * 3 + 1}–${(page - 1) * 3 + directory.shops.length}.` : 'No shops are assigned to this account yet. Create a private shop or open your private invitation.';
            if (!directory.shops.length) {
                grid.innerHTML = '<section class="panel shop-board-empty"><h2>Your next shop starts here.</h2><p>Create a private workspace for your collection. A private invitation can also give this account access to an existing shop.</p><button type="button" class="button primary" data-board-create>Create private shop</button></section>';
                return;
            }
            const entries = directory.shops.map(shop => {
                shopActionUrl(shop);
                const card = document.createElement('article');
                card.className = 'panel shop-board-card';
                card.dataset.shopCard = shop.id;
                card.innerHTML = `<h2>${escape(shop.name)}</h2><p class="helper" role="status">Checking saved setup…</p>`;
                grid.append(card);
                return {shop, card};
            });
            let index = 0;
            const worker = async () => {
                while (current(run) && index < entries.length) {
                    const {shop, card} = entries[index++];
                    try {
                        const {onboarding} = await shopApi(shop, 'onboarding', {signal});
                        if (current(run))
                            renderCard(card, shop, onboarding);
                    }
                    catch (error) {
                        if (current(run))
                            errorCard(card, [403, 404].includes(error.status) ? 'Your access to this shop changed. Refresh the assigned list before continuing.' : error.status === 409 ? 'The shop changed while it was being checked. Refresh to see the latest saved setup.' : 'Saved setup could not be loaded. Refresh before using this shop.');
                    }
                }
            };
            const results = await Promise.allSettled([worker(), worker()]);
            if (current(run) && results.some(result => result.status === 'rejected'))
                throw Error('Some saved setup could not be loaded. Refresh and try again.');
        }
        catch (error) {
            if (current(run)) {
                summary.textContent = 'Your assigned shops could not be loaded.';
                grid.innerHTML = `<section class="panel"><h2>Check your shops again</h2><p class="form-error" role="alert">${escape(error.message)}</p><button type="button" class="button secondary" data-board-refresh>Try again</button></section>`;
            }
        }
        finally {
            if (current(run))
                $('#board-refresh', board).disabled = false;
        }
    };
    const click = event => {
        if (event.target.closest('#board-signout')) { onSignOut(); return; }
        if (event.target.closest('#board-create-shop,[data-board-create]')) { onCreateShop(); return; }
        if (event.target.closest('#board-refresh,[data-board-refresh]')) { refresh(); return; }
        const next = event.target.closest('[data-board-page]');
        if (next && !next.disabled)
            refresh(next.dataset.boardPage === 'previous' ? page - 1 : page + 1);
    };
    board.addEventListener('click', click);
    return {refresh, dispose() { stopped = true; generation++; controller?.abort(); board.removeEventListener('click', click); }};
}
