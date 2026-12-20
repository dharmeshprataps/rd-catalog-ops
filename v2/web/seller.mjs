import {SHOP_ADDRESS_MIN,SHOP_ADDRESS_MAX,SHOP_ADDRESS_PATTERN} from '../shared/shop-address.mjs';
import { api, shopApi } from './api.mjs';
import { $, $$, escape, icon, setError, toast, buttonBusy, emptyState } from './dom.mjs';
import { renderCollection, openProductEditor } from './products.mjs';
import { renderMedia, renderImports, renderSettings } from './workspace.mjs';
import { renderWebsite } from './website.mjs';
import { renderStorefront } from './storefront.mjs';
import { mountOnboarding } from './onboarding.mjs';
import { mountShopBoard } from './shop-board.mjs';
import { canEditShop } from './permissions.mjs';
const NAV = [['collection', 'Collection'], ['media', 'Media'], ['website', 'Website'], ['imports', 'Imports'], ['settings', 'Settings']];
export async function startSeller(root) {
    document.title = 'rd.ai studio · Seller workspace';
    let session = null, shop = null, view = 'collection', dirty = false, cleanup = null, epoch = 0, authBusy = false, pendingToken = '', queuedToken = '', mode = 'login', pendingAction = null, publishing = false;
    const routeSlug = () => location.pathname.match(/^\/v2\/seller\/([^/]+)\/?$/)?.[1] || '';
    const routeAction = () => {
        const query = new URLSearchParams(location.search), requested = query.get('view');
        return {view: NAV.some(([id]) => id === requested) ? requested : 'collection', productId: /^[a-f0-9-]{36}$/i.test(query.get('edit') || '') ? query.get('edit') : null, field: ['name', 'whatsappNumber', 'add-product', 'pick-logo', 'pick-hero'].includes(query.get('field')) ? query.get('field') : null, shopId: query.get('shopId')};
    };
    const fragmentToken = () => { const token = new URLSearchParams(location.hash.slice(1)).get('invite'); return /^[a-f0-9]{64}$/.test(token || '') ? token : ''; };
    const context = { get accountId() { return session?.user?.id ?? null; }, shop: null, products: [], assets: [], collections: [], navigate, refresh, refreshShop, preview, setDirty(value) { dirty = value; const status = $('#draft-state'); if (status)
            status.textContent = value ? 'Unsaved changes' : 'Saved to your workspace'; }, saveWebsite: null };
    const closePrivateDialogs = () => { for (const dialog of document.querySelectorAll('dialog')) {
        for (const video of dialog.querySelectorAll('video'))
            video.pause();
        dialog.close();
        dialog.remove();
    } };
    const loading = () => { root.innerHTML = '<main id="main" class="initial-state"><span class="loader" aria-hidden="true"></span><p>Opening your workspace…</p></main>'; };
    async function begin(preferredShop) {
        let preferredId = preferredShop?.id;
        const run = ++epoch;
        closePrivateDialogs();
        cleanup?.();
        cleanup = null;
        context.saveWebsite = null;
        pendingAction = null;
        dirty = false;
        shop = null; session = null; context.shop = null;
        context.products = []; context.assets = []; context.collections = [];
        loading();
        try {
            const token = fragmentToken();
            if (token) {
                pendingToken = token;
                await api('/auth/invitation', { method: 'POST', data: { token } });
                if (run !== epoch)
                    return;
                history.replaceState(null, '', location.pathname + location.search);
            }
            const requestedSlug = preferredShop?.slug || routeSlug();
            let data = await api('/session' + (requestedSlug ? '?shopSlug=' + encodeURIComponent(requestedSlug) : ''));
            if (run !== epoch)
                return;
            if (data.pendingInvitation && data.user) {
                try {
                    data = await api('/auth/invitation/accept', { method: 'POST', data: {} });
                    pendingToken = '';
                    preferredId = data.shop?.id;
                }
                catch (error) {
                    if ([401, 403].includes(error.status)) {
                        renderAuth(error.message);
                        return;
                    }
                    throw error;
                }
            }
            if (!data.user) {
                renderAuth('', Boolean(data.pendingInvitation || pendingToken));
                return;
            }
            session = data;
            const slug = routeSlug();
            const query = new URLSearchParams(location.search);
            if (!preferredId && !slug && (query.get('view') === 'shops' || data.shops.length > 1)) {
                shop = null;
                context.shop = null;
                history.replaceState(null, '', '/v2/seller?view=shops' + (query.has('page') ? '&page=' + encodeURIComponent(query.get('page')) : ''));
                renderBoard();
                return;
            }
            shop = preferredId ? data.shops.find(s => s.id === preferredId) : slug ? data.shops.find(s => s.slug === slug) : data.shop || data.shops[0];
            const action = preferredId && slug !== shop?.slug ? {view: 'collection', productId: null, field: null, shopId: null} : routeAction();
            if (action.shopId && shop?.id !== action.shopId)
                shop = null;
            if (!shop) {
                renderAccessError();
                return;
            }
            context.shop = shop;
            view = action.view;
            pendingAction = {...action, shopId: shop.id, canEdit: ['owner', 'editor'].includes(shop.membershipRole)};
            history.replaceState(null, '', '/v2/seller/' + encodeURIComponent(shop.slug) + '?view=' + view);
            await refreshData();
            if (run !== epoch)
                return;
            renderShell();
            await navigate(view, { force: true });
        }
        catch (error) {
            if (run !== epoch)
                return;
            if (error.status === 401) {
                renderAuth(error.message);
                return;
            }
            root.innerHTML = `<main id="main" class="initial-state"><a class="wordmark" href="/v2">rd<span>.</span>ai <small>STUDIO</small></a><p class="eyebrow">YOUR WORKSPACE</p><h1>We couldn’t open your shop.</h1><p>${escape(error.message)}</p><button class="button primary" id="retry-workspace">Try again</button><a class="quiet-link" href="/v2/seller">Open seller workspace</a></main>`;
            $('#retry-workspace', root).onclick = () => begin();
        }
    }
    function renderAuth(message = '', invited = false) {
        cleanup?.();
        view = 'collection';
        session = null;
        shop = null;
        context.shop = null;
        root.innerHTML = `<main id="main" class="auth-layout"><section class="auth-copy"><a class="wordmark" href="/v2">rd<span>.</span>ai <small>STUDIO</small></a><p class="eyebrow">YOUR CONTENT. YOUR OWN CORNER.</p><h1>A collection<br>worth <em>discovering.</em></h1><p>Bring your photos, videos and Instagram together in a website that feels like you.</p><div class="auth-promises"><span>${icon('image')} Keep your original media</span><span>${icon('website')} Make the website your own</span><span>${icon('shop')} Connect directly with customers</span></div><div class="auth-art" aria-hidden="true"><span>the</span><strong>collection</strong><span>made yours</span></div></section><section class="auth-card-wrap"><div class="auth-card"><p class="eyebrow">WELCOME TO YOUR WORKSPACE</p><h2 id="auth-title">${mode === 'signup' ? 'Make yourself at home.' : 'Good to see you.'}</h2><p class="muted" id="auth-copy">${mode === 'signup' ? 'Create your account and your private shop in one step.' : 'Sign in to your saved shop and collection.'}</p>${invited ? '<p class="soft-note">You have a private invitation. Use the invited email to open the right shop.</p>' : ''}<form id="auth-form" method="post"><fieldset disabled><legend class="visually-hidden">Seller sign-in</legend><label class="field">Email<input name="email" type="email" required maxlength="254" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" placeholder="you@yourshop.com"></label><label class="field">Password<input name="password" type="password" required minlength="8" maxlength="128" autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" placeholder="Your password"><small>At least 8 characters. No complicated rules.</small></label><p class="form-error" id="auth-error" role="alert" ${message ? '' : 'hidden'}>${escape(message)}</p><button class="button primary full" type="submit" id="auth-submit">${mode === 'signup' ? 'Create account' : 'Sign in'}</button></fieldset></form><p class="auth-switch"><span id="auth-switch-copy">${mode === 'signup' ? 'Already have an account?' : 'New here?'}</span> <button class="quiet-link" id="auth-switch">${mode === 'signup' ? 'Sign in' : 'Create an account'}</button></p><p class="fine-print">Your originals and drafts are private. Publish your website when you are ready.</p></div></section></main>`;
        const form = $('#auth-form', root);
        $('fieldset', form).disabled = false;
        $('#auth-switch', root).onclick = () => { if (authBusy)
            return; const email = form.elements.email.value; mode = mode === 'login' ? 'signup' : 'login'; renderAuth('', invited); $('#auth-form', root).elements.email.value = email; };
        form.onsubmit = async (e) => { e.preventDefault(); if (authBusy || !form.reportValidity())
            return; authBusy = true; buttonBusy($('#auth-submit', root), true, mode === 'signup' ? 'Creating your shop…' : 'Signing in…'); $('#auth-switch', root).disabled = true; setError($('#auth-error', root), ''); try {
            const result = await api('/auth/' + mode, { method: 'POST', data: { email: form.elements.email.value.trim(), password: form.elements.password.value } });
            form.elements.password.value = '';
            pendingToken = '';
            await begin(result.acceptedShopId && result.acceptedShopId === result.shop?.id ? result.shop : undefined);
        }
        catch (error) {
            setError($('#auth-error', root), error);
        }
        finally {
            authBusy = false;
            buttonBusy($('#auth-submit', root), false);
            const toggle = $('#auth-switch', root);
            if (toggle)
                toggle.disabled = false;
            if (queuedToken) {
                const token = queuedToken;
                queuedToken = '';
                history.replaceState(null, '', location.pathname + '#invite=' + token);
                begin();
            }
        } };
    }
    function renderBoard() {
        const board = mountShopBoard(root, {user: session.user, onSignOut: signOut, onCreateShop: () => {
            cleanup?.();
            cleanup = null;
            epoch++;
            renderAccessError({creating: true});
        }});
        cleanup = () => board.dispose();
        board.refresh();
    }
    function renderAccessError({creating: create = false} = {}) {
        const empty=!session.shops.length;
        root.innerHTML = `<main id="main" class="initial-state"><a class="wordmark" href="/v2">rd<span>.</span>ai <small>STUDIO</small></a><p class="eyebrow">YOUR SHOP WORKSPACE</p><h1>${create?'Create another private shop.':empty?'Create your own corner.':'This shop isn’t linked to your account.'}</h1><p>${create?'Give this collection its own private workspace, shop address and website.':empty?'You are signed in. Create a private shop, or open the invitation for a shop you have been given access to.':'Open the private invitation for this shop, or choose one of your own saved shops.'}</p><a class="quiet-link" href="/v2/seller?view=shops">All assigned shops</a><div class="access-shops">${create?'':session.shops.map(s => `<a class="button secondary" href="/v2/seller/${escape(s.slug)}">${escape(s.name)}</a>`).join('')}</div><button class="button primary" id="access-create-shop">Create my own shop</button><form id="new-shop-form" class="panel create-shop-form" hidden><h2>Your new shop</h2><p class="helper">This creates a separate private shop for your account. It does not claim the shop in a shared link.</p><label class="field">Shop name<input name="name" required maxlength="100" autocomplete="organization"></label><label class="field">Shop address<input name="slug" required minlength="${SHOP_ADDRESS_MIN}" maxlength="${SHOP_ADDRESS_MAX}" pattern="${escape(SHOP_ADDRESS_PATTERN)}" autocapitalize="none" spellcheck="false" placeholder="your-shop-name"><small>${SHOP_ADDRESS_MIN}–${SHOP_ADDRESS_MAX} lowercase letters, numbers or hyphens. This address belongs to your new shop.</small></label><p id="create-shop-error" class="form-error" role="alert" hidden></p><button type="submit" class="button primary">Create private shop</button><button type="button" class="quiet-link" data-cancel-create-shop>Cancel</button></form><button class="quiet-link" id="access-signout">Use another account</button></main>`;
        $('#access-signout', root).onclick = signOut;
        const form=$('#new-shop-form',root),open=$('#access-create-shop',root),submit=$('button[type="submit"]',form),accessEpoch=epoch,accessAccount=session.user.id;let creating=false;
        const currentAccess=()=>form.isConnected&&epoch===accessEpoch&&session?.user?.id===accessAccount;
        open.onclick=()=>{form.hidden=false;open.hidden=true;form.elements.name.focus();};
        $('[data-cancel-create-shop]',form).onclick=()=>{if(creating)return;if(create){begin();return;}form.hidden=true;open.hidden=false;open.focus();};
        form.onsubmit=async event=>{
            event.preventDefault();if(creating||!form.reportValidity())return;creating=true;buttonBusy(submit,true,'Creating…');setError($('#create-shop-error',form),'');const data={name:form.elements.name.value.trim(),slug:form.elements.slug.value.trim()};
            form.elements.name.disabled=true;form.elements.slug.disabled=true;
            const existing=async()=>{const result=await api('/session?shopSlug='+encodeURIComponent(data.slug));return result.shop?.slug===data.slug&&result.shop.name===data.name&&result.shop.membershipRole==='owner'?result.shop:null;};
            const openCreated=async assigned=>{history.replaceState(null,'','/v2/seller/'+encodeURIComponent(assigned.slug)+'?view=collection');await begin(assigned);};
            try{
                // Reconcile this exact chosen address before repeating a request.
                const prior=await existing();if(!currentAccess())return;if(prior){await openCreated(prior);return;}
                let result;try{result=await api('/shops',{method:'POST',data});}catch(error){if(!currentAccess())return;const recovered=await existing().catch(()=>null);if(!currentAccess())return;if(recovered){await openCreated(recovered);return;}throw error;}
                if(currentAccess())await openCreated(result.shop);
            }catch(error){if(form.isConnected)setError($('#create-shop-error',form),error);}
            finally{creating=false;if(form.isConnected){buttonBusy(submit,false);form.elements.name.disabled=false;form.elements.slug.disabled=false;}}
        };
        if(create)open.click();
    }
    async function refreshData() {
        if (!context.shop || !session?.user)return false;
        const selected = {id: context.shop.id}, run = epoch, accountId = session.user.id;
        const [info, products, assets, collections] = await Promise.all([shopApi(selected, ''), shopApi(selected, 'products'), shopApi(selected, 'assets'), shopApi(selected, 'collections')]);
        if (run !== epoch || session?.user?.id !== accountId || context.shop?.id !== selected.id)return false;
        shop = info.shop;
        context.shop = shop;
        context.products = products.products || [];
        context.assets = assets.assets || [];
        context.collections = collections.collections || [];
        return true;
    }
    async function refreshShop() {
        if (!context.shop || !session?.user)return false;
        const selected = {id: context.shop.id}, run = epoch, accountId = session.user.id;
        let info;
        try { info = await shopApi(selected, ''); }
        catch (error) { if (run === epoch && [403, 404].includes(error.status)) { closePrivateDialogs(); context.setDirty(false); await begin(); return false; } throw error; }
        if (run !== epoch || session?.user?.id !== accountId || context.shop?.id !== selected.id)return false;
        const previousRole = context.shop.membershipRole;
        shop = info.shop;
        context.shop = shop;
        if (previousRole !== shop.membershipRole) {
            closePrivateDialogs();
            context.setDirty(false);
            if (previousRole && !canEditShop(context)) toast('Your access changed to read-only. Saved content is still available.');
        }
        syncPermissions();
        const title = $('#workspace-shop-name', root);
        if (title)title.textContent = shop.name;
        const link = $('#open-live-site', root);
        if (link) {link.href = '/v2/s/' + shop.slug;link.hidden = !shop.publishedRevisionId;}
        const privateLink = $('#open-private-site', root);
        if (privateLink)privateLink.hidden = Boolean(shop.publishedRevisionId);
        const publish = $('#publish-state', root);
        if (publish)publish.textContent = shop.publishedRevisionId ? 'Website published' : 'Your website is a draft';
        return true;
    }
    function syncPermissions() {
        const publish = $('#publish-website', root);
        if (publish) publish.hidden = !canEditShop(context);
        const state = $('#draft-state', root);
        if (state) state.textContent = canEditShop(context) ? dirty ? 'Unsaved changes' : 'Saved to your workspace' : 'Read-only access';
    }
    function renderShell() {
        root.innerHTML = `<div class="seller-app"><aside class="sidebar"><a class="wordmark" href="/v2/seller">rd<span>.</span>ai <small>STUDIO</small></a><a class="quiet-link workspace-all-shops" href="/v2/seller?view=shops" data-all-shops>All shops ${icon('chevron')}</a><div class="workspace-shop"><span class="shop-initial">${escape(shop.name.slice(0, 1).toUpperCase())}</span><div><strong id="workspace-shop-name">${escape(shop.name)}</strong><span>Your workspace</span></div></div>${session.shops.length > 1 ? `<label class="field shop-switcher"><span class="visually-hidden">Switch shop</span><select id="workspace-shop-select">${session.shops.map(s => `<option value="${escape(s.slug)}" ${s.id === shop.id ? 'selected' : ''}>${escape(s.name)}</option>`).join('')}</select></label>` : ''}<nav class="sidebar-nav" aria-label="Seller workspace">${NAV.map(([id, label]) => `<button data-nav="${id}">${icon(id)}<span>${label}</span></button>`).join('')}</nav><a class="sidebar-public-link" id="open-live-site" href="/v2/s/${escape(shop.slug)}" target="_blank" rel="noopener noreferrer" ${shop.publishedRevisionId ? '' : 'hidden'}>${icon('external')} Open your website</a><button type="button" class="sidebar-public-link" id="open-private-site" ${shop.publishedRevisionId ? 'hidden' : ''}>${icon('website')} Private preview</button><div class="sidebar-account"><span class="account-avatar">${escape((session.user.displayName || session.user.email || 'S').slice(0, 1).toUpperCase())}</span><div><strong>${escape(session.user.displayName || 'Your account')}</strong><small>${escape(session.user.email)}</small></div><button id="signout" class="icon-button" aria-label="Sign out">${icon('logout')}</button></div></aside><div class="workspace-main"><header class="workspace-header"><a class="wordmark mobile-brand" href="/v2/seller">rd<span>.</span>ai</a><a class="icon-button mobile-board-link" href="/v2/seller?view=shops" data-all-shops aria-label="All shops">${icon('shop')}</a><div class="workspace-status"><span class="status-dot ready"></span><span id="draft-state">Saved to your workspace</span></div><div class="workspace-actions"><span id="publish-state" class="helper">${shop.publishedRevisionId ? 'Website published' : 'Your website is a draft'}</span><button class="button secondary small" id="preview-saved">Preview</button><button class="button primary small" id="publish-website">Publish website</button></div></header><main id="main" class="workspace-content" tabindex="-1"></main><footer class="workspace-footer"><span>Original stories. Your own storefront.</span><span>rd.ai studio</span></footer></div><nav class="mobile-nav" aria-label="Seller workspace">${NAV.map(([id, label]) => `<button data-nav="${id}">${icon(id)}<span>${label === 'Collection' ? 'Pieces' : label}</span></button>`).join('')}</nav></div>`;
        for (const button of $$('[data-nav]', root))
            button.onclick = () => navigate(button.dataset.nav);
        for (const link of $$('[data-all-shops]', root))
            link.onclick = event => {
                if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button!==0)return;
                if (dirty && !confirm('You have unsaved changes. Open all shops without saving?')) {
                    event.preventDefault();
                    return;
                }
                context.setDirty(false);
            };
        $('#signout', root).onclick = signOut;
        $('#workspace-shop-select', root)?.addEventListener('change', e => { if (dirty && !confirm('You have unsaved changes. Switch shops anyway?')) {
            e.target.value = shop.slug;
            return;
        } location.assign('/v2/seller/' + e.target.value); });
        $('#preview-saved', root).onclick = preview;
        $('#open-private-site', root).onclick = preview;
        $('#publish-website', root).onclick = publish;
        syncPermissions();
    }
    async function navigate(next, { force = false } = {}) { if (!NAV.some(([id]) => id === next))next='collection';if (!force && next === view)
        return; if (!force && dirty && !confirm('You have unsaved changes. Leave without saving?'))
        return; cleanup?.(); cleanup = null; context.saveWebsite = null; dirty = false; view = next; history.replaceState(null,'','/v2/seller/'+encodeURIComponent(context.shop.slug)+'?view='+view); const run = ++epoch; for (const button of $$('[data-nav]', root)) {
        const selected = button.dataset.nav === view;
        button.classList.toggle('selected', selected);
        if (selected)
            button.setAttribute('aria-current', 'page');
        else
            button.removeAttribute('aria-current');
    } const main = $('#main', root); if (!main)
        return; const panel = document.createElement('div'); panel.className = 'workspace-page'; main.replaceChildren(panel); panel.innerHTML = '<div class="inline-loading"><span class="loader"></span><p>Opening…</p></div>'; window.scrollTo({ top: 0, behavior: 'instant' }); try {
        if (!await refreshShop() || run !== epoch || !panel.isConnected) return;
        const render = { collection: renderCollection, media: renderMedia, website: renderWebsite, imports: renderImports, settings: renderSettings }[view] || renderCollection;
        const dispose = await render(panel, context);
        if (run !== epoch) {
            dispose?.();
            return;
        }
        if (view === 'collection') {
            const setupHost=document.createElement('section');setupHost.className='panel onboarding-panel';setupHost.id='shop-onboarding';panel.prepend(setupHost);
            const setup=mountOnboarding(setupHost,context);setup.refresh();
            cleanup=()=>{setup.dispose();dispose?.();};
        } else cleanup = dispose;
        syncPermissions();
        if (pendingAction?.shopId === context.shop.id && pendingAction.view === view) {
            const action = pendingAction;
            pendingAction = null;
            if (action.canEdit && canEditShop(context) && view === 'collection' && action.productId) {
                try {
                    const data = await shopApi(context.shop, 'products/' + encodeURIComponent(action.productId));
                    if (run !== epoch || !panel.isConnected)
                        return;
                    openProductEditor(data.product, context);
                }
                catch (error) { if (run === epoch && panel.isConnected)toast(error.message, 'error'); }
            }
            else if (action.canEdit && canEditShop(context) && view === 'collection' && action.field === 'add-product')
                openProductEditor(null, context);
            const selectors = {name: '#shop-settings-form [name="name"]', whatsappNumber: '#shop-settings-form [name="whatsappNumber"]', 'pick-logo': '#pick-logo', 'pick-hero': '#pick-hero'};
            const field = action.canEdit && canEditShop(context) && selectors[action.field] && $(selectors[action.field], panel);
            if (field) { field.scrollIntoView({block: 'center', behavior: 'instant'}); field.focus({preventScroll: true}); }
            if (view === 'website')$('#publication-readiness', panel)?.scrollIntoView({block: 'start', behavior: 'instant'});
        }
    }
    catch (error) {
        if (run !== epoch)
            return;
        panel.innerHTML = `<div class="panel page-error"><h2>This page couldn’t load.</h2><p>${escape(error.message)}</p><button class="button secondary" id="retry-page">Try again</button></div>`;
        $('#retry-page', panel).onclick = () => navigate(view, { force: true });
    } }
    async function refresh() { if(await refreshData())await navigate(view, { force: true }); }
    async function signOut() { if (dirty && !confirm('You have unsaved changes. Sign out anyway?'))
        return; try {
        await api('/auth/logout', { method: 'POST', data: {} });
        epoch++;
        closePrivateDialogs();
        cleanup?.();
        dirty = false;
        pendingToken = '';
        context.products = [];
        context.assets = [];
        context.collections = [];
        mode = 'login';
        renderAuth();
    }
    catch (error) {
        toast(error.message, 'error');
    } }
    async function preview() { const selectedId = context.shop?.id, run = epoch; if (!selectedId) return; try {
        const data = await shopApi({id: selectedId}, 'preview');
        if (epoch !== run || context.shop?.id !== selectedId) return;
        const dialog = document.createElement('dialog');
        dialog.className = 'website-preview-dialog';
        dialog.innerHTML = `<div class="preview-dialog-header"><span>Saved draft · Private preview</span><button class="icon-button" aria-label="Close website preview">${icon('close')}</button></div><div id="full-website-preview"></div>`;
        document.body.append(dialog);
        dialog.showModal();
        const dispose = renderStorefront($('#full-website-preview', dialog), data.storefront, { preview: true });
        $('.preview-dialog-header button', dialog).onclick = () => { dispose?.(); dialog.close(); dialog.remove(); };
        dialog.addEventListener('cancel', () => { dispose?.(); dialog.remove(); });
    }
    catch (error) {
        toast(error.message, 'error');
    } }
    async function publish() {
        if (publishing) return;
        if (dirty) { toast('Save your draft changes before publishing.'); return; }
        publishing = true; const selectedShopId = context.shop?.id, run = epoch, button = $('#publish-website', root); buttonBusy(button, true, 'Checking…');
        try {
            if (!await refreshShop() || epoch !== run || !canEditShop(context) || context.shop?.id !== selectedShopId) return;
            const selected = {id: selectedShopId}, draftVersion = context.shop.draftVersion;
            const comparison = view === 'website' && context.publicationChanges;
            if (comparison && comparison.version !== null && comparison.version !== draftVersion) {
                await comparison.refresh();
                if (epoch === run && context.shop?.id === selectedShopId)
                    toast('Your shop changed. Review the dress comparison, then publish.');
                return;
            }
            const {readiness} = await shopApi(selected, 'readiness');
            if (epoch !== run || !canEditShop(context) || context.shop?.id !== selectedShopId) return;
            if (!readiness.canPublish) { toast('An owner or editor can publish this website.'); return; }
            if (!readiness.ready) {
                await navigate('website', {force:true});
                $('#publication-readiness', root)?.scrollIntoView({block:'start', behavior:'smooth'});
                toast('Complete the highlighted publication details, then publish.');
                return;
            }
            if (readiness.draftVersion !== draftVersion)
                throw Error('Your shop changed in another session. Reload and review it before publishing.');
            button.textContent = 'Publishing…';
            await shopApi(selected, 'publish', {method:'POST', data:{expectedVersion:draftVersion}});
            if (epoch !== run || context.shop?.id !== selectedShopId) return;
            await refreshShop();
            toast('Your website is published. The customer link now shows this version.');
            await navigate(view, {force:true});
        } catch (error) { toast(error.message, 'error'); }
        finally { publishing = false; buttonBusy(button, false); }
    }
    let refreshingRole = false;
    const refreshRole = async () => {
        if (refreshingRole || !context.shop || !session?.user) return;
        refreshingRole = true; const role = context.shop.membershipRole;
        try { if (await refreshShop() && role !== context.shop?.membershipRole) await refresh(); } catch (error) { if (error.status !== 401) toast('Access could not be refreshed. Reopen this shop before editing.'); } finally { refreshingRole = false; }
    };
    window.addEventListener('focus', refreshRole);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshRole(); });
    document.addEventListener('v2-signed-out', () => { epoch++; closePrivateDialogs(); cleanup?.(); dirty = false; context.products = []; context.assets = []; context.collections = []; renderAuth('Sign in again to open your saved shop.'); });
    window.addEventListener('beforeunload', e => { if (dirty) {
        e.preventDefault();
        e.returnValue = '';
    } });
    window.addEventListener('hashchange', () => { const token = fragmentToken(); if (!token)
        return; if (authBusy) {
        queuedToken = token;
        return;
    } if (dirty && !confirm('You have unsaved changes. Open this shop invitation?'))
        return; begin(); });
    await begin();
}
