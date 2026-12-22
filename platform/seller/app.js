import { openSellerInsights, closeSellerInsights } from './insights.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const API = '/api/platform';
const SHOP_SLUG = /^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/;
const sellerRoute = location.pathname.match(/^\/seller(?:\/([a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])))?\/?$/);
let selectedShopSlug = sellerRoute?.[1] || '';
function invitationFromFragment() {
  const token = new URLSearchParams(location.hash.slice(1)).get('invite');
  return token && /^[a-f0-9]{64}$/.test(token) ? token : '';
}
let inviteToken = invitationFromFragment();
let invitationPrepared = false;
let pendingInvitation = false;
let queuedInviteToken = '';
if (location.hash) {
  // Keep a valid invitation until the server has saved its HttpOnly cookie.
  // Removing it sooner would lose access if the page is refreshed during setup.
  if (!inviteToken) history.replaceState(null, '', location.pathname + location.search);
}
let authMode = 'login';
let authBusy = false;
let workspaceVersion = 0;
const productFields = ['listingType','securityDeposit','title', 'description', 'price', 'sizes', 'fabric', 'work', 'availability', 'colour', 'category'];
const shopFields = ['name', 'slug', 'instagramHandle', 'whatsappNumber', 'description'];
const state = { user: null, shop: null, shops: [], products: [], intakes: new Map(), importPlan: null, importIndex: 0, importCreated: 0, importReused: 0, importing: false, importStop: false, importFileRead: 0, view: 'collection', filter: 'all', query: '', editor: null, editorBaseline: '', shopBaseline: '', uploads: new Map(), uploadBatch: null, saving: false, productsLoading: false, productsLoaded: false, sourceMode: 'photos', step: 'source', slugEdited: false, noticeTimer: null };
const profileImport = { capability: null, job: null, loading: false, submitting: false, cancelling: false, pending: null, baseline: '', timer: null, controller: null, session: 0, refreshed: new Set() };
const ACTIVE_PROFILE_STATES = new Set(['queued', 'collecting', 'analyzing', 'applying']);
let sourcesLoading = false;
let savedPosts = [];
let reconcilingVersion = null;
let sourcesReady = false;
const developmentView = new URLSearchParams(location.search).get('dev') === '1';
$('#advanced-instagram-import').hidden = !developmentView;

function setText(selector, value) { $(selector).textContent = String(value ?? ''); }
function show(selector, visible = true) { $(selector).hidden = !visible; }
function errorMessage(data, fallback) {
  if (typeof data?.error === 'string') return data.error;
  if (typeof data?.error?.message === 'string') return data.error.message;
  if (typeof data?.message === 'string') return data.message;
  return fallback;
}
async function api(path, options = {}) {
  const version = workspaceVersion;
  const response = await fetch(`${API}${path}`, { credentials: 'same-origin', ...options, headers: { ...(selectedShopSlug ? { 'X-Catalog-Shop': selectedShopSlug } : {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
  const raw = await response.text();
  let result;
  try { result = raw ? JSON.parse(raw) : {}; } catch { result = {}; }
  if (version !== workspaceVersion && path !== '/session' && !path.startsWith('/auth/')) {
    const stale = new Error('This workspace session changed.'); stale.name = 'AbortError'; throw stale;
  }
  if (!response.ok) {
    const error = new Error(errorMessage(result, raw || `Request failed (${response.status}).`));
    error.status = response.status;
    if (response.status === 401 && !path.startsWith('/auth/')) profileImportSignedOut();
    throw error;
  }
  return result;
}
function formError(selector, message = '') { setText(selector, message); show(selector, Boolean(message)); }
function notice(message) {
  clearTimeout(state.noticeTimer);
  setText('#global-notice', message);
  show('#global-notice', Boolean(message));
  if (message) state.noticeTimer = setTimeout(() => show('#global-notice', false), 7000);
}
function formValue(form, name) { return form.elements.namedItem(name)?.value ?? ''; }
function safeUrl(value) {
  if (!value || typeof value !== 'string') return '';
  try {
    const parsed = new URL(value, location.origin);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch { return ''; }
}
function reelUrl(value) {
  if (!value.trim()) return '';
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' || !['instagram.com', 'www.instagram.com'].includes(parsed.hostname) || parsed.port || parsed.username || parsed.password || !/^\/(?:reel|p|tv)\/[A-Za-z0-9_-]{5,64}\/?$/.test(parsed.pathname)) return '';
    return `https://www.instagram.com${parsed.pathname.replace(/\/$/, '')}/`;
  } catch { return ''; }
}
function shopPath() {
  const path=state.shop.cataloguePath;
  return typeof path==='string'&&(/^\/preview\/[a-f0-9]{64}$/.test(path)||path===`/s/${state.shop.slug}`)?path:`/s/${encodeURIComponent(state.shop.slug)}`;
}
function mediaOf(product, kind) {
  if (kind === 'photo' && Array.isArray(product?.photos)) return product.photos.find(photo => photo.id === product.coverMediaId) || product.photos[0] || null;
  if (kind === 'video' && Array.isArray(product?.reels)) return product.reels.find(reel => reel.media)?.media || null;
  const entry = product?.[`${kind}Media`];
  if (entry && typeof entry === 'object') return { ...entry, url: safeUrl(entry.url) };
  const url = safeUrl(product?.[`${kind}Url`]);
  return url ? { id: product[`${kind}MediaId`], url } : null;
}
function blankEditor() {
  return { title: '', description: '', price: '', sizes: '', fabric: '', work: '', listingType:'sale',securityDeposit:'',availability:'in-stock', colour: '', category: '', photos: [], reels: [], coverMediaId: null, reelUrl: '', photoMediaId: null, videoMediaId: null, photoMedia: null, videoMedia: null, factsConfirmed: false, status: 'draft', intakeRequestId: crypto.randomUUID(), intakePayload: null, intake: null };
}
function editorValues() {
  const form = $('#product-form');
  const value = {};
  productFields.forEach((key) => { value[key] = formValue(form, key).trim(); });
  value.factsConfirmed = $('#facts-confirmed').checked;
  value.photoMediaIds = (state.editor?.photos || []).map(photo => photo.id);
  value.reels = (state.editor?.reels || []).map(reel => ({ ...(reel.mediaId ? { mediaId: reel.mediaId } : {}), ...(reel.url ? { url: reel.url } : {}) }));
  value.coverMediaId = state.editor?.coverMediaId || null;
  value.status = state.editor?.status || 'draft';
  return value;
}
function shopValues(form = $('#shop-form')) {
  const value = {};
  shopFields.forEach((key) => { value[key] = formValue(form, key).trim(); });
  value.instagramHandle = value.instagramHandle.replace(/^@/, '');
  return value;
}
function editorDirty() { return Boolean(state.editor && (JSON.stringify(editorValues()) !== state.editorBaseline || $('#reel-url').value.trim())); }
function shopDirty() { return Boolean(state.shop && JSON.stringify(shopValues()) !== state.shopBaseline); }
function currentDirty() {
  if (state.user && !state.shop) return ['name', 'slug', 'instagramHandle', 'whatsappNumber'].some((name) => formValue($('#create-shop-form'), name).trim());
  return state.view === 'editor' ? editorDirty() : state.view === 'shop' ? shopDirty() : profileImportDirty();
}
function refreshDirty() { show('#unsaved-indicator', editorDirty()); }
function canLeave() {
  if (state.importing) { notice('An import is in progress. Choose “Stop after this draft” before leaving.'); return false; }
  if (state.saving) { notice('Please wait for your changes to finish saving.'); return false; }
  if ((state.uploads.size || state.uploadBatch) && !window.confirm('A media upload is still in progress. Cancel it and leave this product?')) return false;
  if (currentDirty() && !window.confirm('You have unsaved changes. Leave without saving them?')) return false;
  if (state.uploadBatch) state.uploadBatch.stop = true;
  for (const upload of state.uploads.values()) upload.xhr.abort();
  return true;
}
function markEditorBaseline() { state.editorBaseline = JSON.stringify(editorValues()); refreshDirty(); }
function updateBusy() {
  const busy = state.saving || state.uploads.size > 0 || Boolean(state.uploadBatch);
  ['#save-product', '#publish-product', '#availability-action', '#archive-product'].forEach((selector) => { $(selector).disabled = busy; });
  $('#continue-details').disabled = busy;
  $('#save-shop').disabled = state.saving;
  ['#photo-file', '#video-file', '#cover-file', '#add-gallery-reel', '#gallery-add-photos', '#gallery-add-videos', '#gallery-add-reel-link'].forEach(selector => { $(selector).disabled = busy; });
  $$('label.upload-zone[role="button"]').forEach(label => label.setAttribute('aria-disabled', String(busy)));
  $$('.gallery-actions button').forEach(button => { button.disabled = busy || button.dataset.boundary === 'true'; });
}
function navigate(view, { force = false } = {}) {
  if (view === state.view && view !== 'add') return;
  if (!force && !canLeave()) return;
  notice('');
  if (view !== 'insights') closeSellerInsights();
  if (view === 'add') { openEditor(null, true); return; }
  if (view !== 'editor') {
    state.editor = null;
    $('#video-preview').pause();
    $$('#reel-gallery video').forEach(video => video.pause());
    if ($('#gallery-image-dialog').open) $('#gallery-image-dialog').close();
  }
  state.view = view;
  ['collection', 'editor', 'shop', 'insights'].forEach((name) => show(`#${name}-screen`, name === view));
  $$('[data-view]').forEach((button) => {
    const active = button.dataset.view === view || (view === 'editor' && button.dataset.view === 'add');
    if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  });
  if (view === 'shop') fillShop();
  if (view === 'insights') openSellerInsights({ shopSlug: state.shop.slug });
  window.scrollTo({ top: 0, behavior: 'instant' });
  const heading = document.querySelector(`#${view}-screen h1`) || document.querySelector(`#${view}-screen`);
  if (heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
}
function showSignIn(message = '') {
  show('#loading-screen', false);
  show('#signin-screen');
  show('#auth-invite-note', pendingInvitation || Boolean(inviteToken));
  formError('#auth-error', message);
}
function openInvitation(token) {
  if (!token) return;
  // Finish an in-flight password submission before changing its invitation.
  if (authBusy) { queuedInviteToken = token; return; }
  if (!canLeave()) return;
  inviteToken = token; invitationPrepared = false; pendingInvitation = false;
  $('#auth-password').value = '';
  authMode = 'login'; updateAuthMode();
  start();
}
async function start() {
  const version = ++workspaceVersion;
  closeSellerInsights();
  stopProfileImportPolling();
  ['loading', 'error', 'signin', 'onboarding'].forEach((name) => show(`#${name}-screen`, name === 'loading'));
  show('#workspace', false);
  show('#bottom-nav', false);
  show('#account-controls', false);
  state.user = null; state.shop = null; state.shops = [];
  state.products = []; state.productsLoaded = false; state.productsLoading = false;
  state.intakes.clear(); state.editor = null;
  $('#product-grid').replaceChildren();
  clearSavedSources();
  try {
    if (!sellerRoute) throw new Error('This seller workspace link is invalid.');
    if (inviteToken && !invitationPrepared) {
      await api('/auth/invitation', { method: 'POST', body: JSON.stringify({ inviteToken }) });
      if (version !== workspaceVersion) return;
      invitationPrepared = true;
      history.replaceState(null, '', location.pathname + location.search);
    }
    const auth = await api('/auth/status');
    if (version !== workspaceVersion) return;
    pendingInvitation = Boolean(auth.pendingInvitation);
    if (pendingInvitation && auth.user?.method === 'password') {
      try {
        const accepted = await api('/auth/invitation/accept', { method: 'POST', body: '{}' });
        if (version !== workspaceVersion) return;
        if (accepted.selectedShopSlug && SHOP_SLUG.test(accepted.selectedShopSlug)) selectWorkspacePath(accepted.selectedShopSlug);
        inviteToken = ''; invitationPrepared = false; pendingInvitation = false;
      } catch (error) {
        if (version !== workspaceVersion) return;
        if (![401, 403].includes(error.status)) throw error;
        // Another account may already be signed in. Its session cannot claim
        // this shop; signing in with the invited account can still redeem it.
        showSignIn(error.message);
        return;
      }
    }
    // Legacy Sites sign-in is a separate account identity. An invitation to a
    // simple seller account must be redeemed through its email/password login.
    if (pendingInvitation) { showSignIn(); return; }
    if (!auth.user) { showSignIn(); return; }
    const data = await api('/session');
    if (version !== workspaceVersion) return;
    state.user = data.user || null;
    state.shop = data.shop || null;
    state.shops = Array.isArray(data.shops) ? data.shops.filter(shop => shop && SHOP_SLUG.test(shop.slug || '')) : state.shop ? [state.shop] : [];
    show('#loading-screen', false);
    if (!state.user) { showSignIn(); return; }
    setText('#account-name', state.user.displayName || 'Your account');
    show('#account-controls');
    if (selectedShopSlug && (!state.shop || state.shop.slug !== selectedShopSlug)) throw new Error('This shop is not available to your account. Use the account invited to this shop.');
    updateShopSwitcher();
    if (!state.shop) { show('#onboarding-screen'); return; }
    selectWorkspacePath(state.shop.slug);
    initializeWorkspace();
  } catch (error) {
    if (version !== workspaceVersion) return;
    show('#loading-screen', false);
    setText('#startup-error', error.message);
    show('#error-screen');
  }
}
function selectWorkspacePath(slug) {
  if (!SHOP_SLUG.test(slug || '')) return;
  selectedShopSlug = slug;
  history.replaceState(null, '', `/seller/${encodeURIComponent(slug)}`);
}
function updateShopSwitcher() {
  const select = $('#shop-switcher');
  select.replaceChildren();
  for (const shop of state.shops) {
    const option = document.createElement('option');
    option.value = shop.slug; option.textContent = shop.name || shop.slug;
    option.selected = shop.slug === state.shop?.slug; select.append(option);
  }
  show('#shop-switcher-wrap', state.shops.length > 1);
}
function updateAuthMode() {
  const signup = authMode === 'signup';
  setText('#auth-submit', signup ? 'Create account' : 'Sign in');
  setText('#auth-mode-label', signup ? 'Already have an account?' : 'New here?');
  setText('#auth-mode-toggle', signup ? 'Sign in' : 'Create an account');
  $('#auth-password').autocomplete = signup ? 'new-password' : 'current-password';
  formError('#auth-error');
}
$('#auth-mode-toggle').addEventListener('click', () => {
  if (authBusy) return;
  authMode = authMode === 'login' ? 'signup' : 'login'; updateAuthMode();
});
$('#auth-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (authBusy || !event.currentTarget.reportValidity()) return;
  authBusy = true; $('#auth-submit').disabled = true; $('#auth-mode-toggle').disabled = true;
  formError('#auth-error');
  try {
    const body = { email: $('#auth-email').value.trim(), password: $('#auth-password').value, ...(inviteToken ? { inviteToken } : {}) };
    const result = await api(`/auth/${authMode}`, { method: 'POST', body: JSON.stringify(body) });
    $('#auth-password').value = '';
    if (result.selectedShopSlug && SHOP_SLUG.test(result.selectedShopSlug)) selectWorkspacePath(result.selectedShopSlug);
    inviteToken = ''; invitationPrepared = false; pendingInvitation = false;
    await start();
  } catch (error) { formError('#auth-error', error.message); }
  finally {
    authBusy = false; $('#auth-submit').disabled = false; $('#auth-mode-toggle').disabled = false;
    if (queuedInviteToken) { const token = queuedInviteToken; queuedInviteToken = ''; openInvitation(token); }
  }
});
async function signOut() {
  if (!canLeave()) return;
  $('#signout-button').disabled = true; $('#switch-account').disabled = true;
  try {
    await api('/auth/logout', { method: 'POST', body: '{}' });
    inviteToken = ''; invitationPrepared = false; pendingInvitation = false;
    $('#auth-password').value = '';
    profileImportSignedOut();
    notice('Signed out.');
  } catch (error) { notice(error.message); }
  finally { $('#signout-button').disabled = false; $('#switch-account').disabled = false; }
}
$('#signout-button').addEventListener('click', signOut);
$('#switch-account').addEventListener('click', signOut);
$('#shop-switcher').addEventListener('change', event => {
  const slug = event.target.value;
  if (!SHOP_SLUG.test(slug) || !state.shops.some(shop => shop.slug === slug)) return;
  if (!canLeave()) { event.target.value = state.shop?.slug || ''; return; }
  location.assign(`/seller/${encodeURIComponent(slug)}`);
});
$('#auth-fields').disabled = false;
function initializeWorkspace() {
  show('#onboarding-screen', false);
  show('#workspace');
  show('#bottom-nav');
  state.view = '';
  fillShop();
  updateShopIdentity();
  navigate('collection', { force: true });
  loadProducts();
  loadProfileImports();
  loadSavedSources();
}
function placeImportButton(compact) {
  const entry = $('.instagram-entry');
  const host = compact ? $('.collection-tools') : entry;
  const button = $('#open-instagram-import');
  if (button.parentElement !== host) host.append(button);
  entry.hidden = compact;
}
function clearSavedSources() {
  savedPosts=[]; sourcesReady=false; placeImportButton(false);
  $('#saved-source-grid').replaceChildren();
  $('#saved-sources').open = false;
  show('#saved-sources', false);
  sourcesLoading = false;
}
function sourcePhotoUrl(value) {
  try {
    const url = new URL(value, location.origin);
    return url.origin === location.origin && /^\/api\/platform\/media\/[a-f0-9-]{36}$/i.test(url.pathname) && !url.search && !url.hash ? url.href : '';
  } catch { return ''; }
}
function sourceImagePlaceholder() {
  const placeholder = document.createElement('section');
  placeholder.className = 'saved-source-placeholder';
  const title = document.createElement('strong'); title.textContent = 'Image unavailable';
  const description = document.createElement('p'); description.textContent = 'Open the original post to view this garment.';
  placeholder.append(title, description);
  return placeholder;
}
async function loadSavedSources() {
  if (!state.user || !state.shop || sourcesLoading) return;
  const version = workspaceVersion;
  sourcesLoading = true; $('#refresh-sources').disabled = true;
  try {
    const data = await api('/sources');
    if (version !== workspaceVersion || !state.user) return;
    if (!Array.isArray(data.sources) || data.sources.length > 100 || !data.summary) throw new Error('Saved content could not be read. Please refresh.');
    const sources = data.sources, summary = data.summary;
    savedPosts=sources; sourcesReady=true; placeImportButton(sources.length > 0); renderProfileImport(); renderProducts(); recoverFailedCaptures();
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    setText('#saved-source-count', `${count(summary.captured)} posts`);
    setText('#saved-source-summary', `${count(summary.captured)} posts · ${count(summary.photos)} photos · ${count(summary.videos)} videos saved to this shop.`);
    const grid = $('#saved-source-grid'); grid.replaceChildren();
    for (const source of sources) {
      const card = document.createElement('article'); card.className = 'saved-source-card';
      const photos = (Array.isArray(source.photos) ? source.photos : []).slice(0, 4);
      const picture = photos.map(photo => sourcePhotoUrl(photo?.url)).find(Boolean);
      if (picture) {
        const image = document.createElement('img'); image.alt = 'Saved Instagram post'; image.loading = 'lazy';
        image.addEventListener('error', () => image.replaceWith(sourceImagePlaceholder()), { once: true });
        image.src = picture; card.append(image);
      } else card.append(sourceImagePlaceholder());
      const copy = document.createElement('div');
      appendText(copy, 'p', `Post ${Number.isInteger(source.order) ? source.order + 1 : ''} · ${photos.length} ${photos.length === 1 ? 'photo' : 'photos'}${source.video ? ' · video saved' : ''}`, 'saved-source-meta');
      if (source.caption) appendText(copy, 'p', String(source.caption).slice(0, 350), 'saved-source-caption');
      if (source.importStatus) appendText(copy, 'p', `Import: ${String(source.importStatus).slice(0, 40)}`, 'helper');
      const original = reelUrl(typeof source.url === 'string' ? source.url : '');
      if (original) { const link = document.createElement('a'); link.href = original; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Open original post'; link.className = 'text-link'; copy.append(link); }
      card.append(copy); grid.append(card);
    }
    formError('#saved-source-error'); show('#saved-sources', developmentView && sources.length > 0);
  } catch (error) {
    if (version !== workspaceVersion || !state.user || error.name === 'AbortError') return;
    if (error.status !== 404) { show('#saved-sources'); formError('#saved-source-error', error.message); }
  } finally { if (version === workspaceVersion) { sourcesLoading = false; $('#refresh-sources').disabled = false; } }
}
$('#refresh-sources').addEventListener('click', loadSavedSources);
function updateShopIdentity() {
  setText('#collection-eyebrow', state.shop.name || 'YOUR SHOP');
  setText('#settings-account-name', state.user.displayName || 'your account');
  const url = new URL(shopPath(), location.origin).href;
  setText('#shop-link-display', url);
  $('#preview-shop').href = shopPath();
  show('#whatsapp-reminder', !state.shop.whatsappNumber);
}
function normalizePhone(value) {
  const normalized = value.trim().replace(/[\s()\-]/g, '').replace(/^\+/, '');
  if (normalized && !/^[1-9]\d{7,14}$/.test(normalized)) throw new Error('Enter a WhatsApp number with its country code, for example +91 98765 43210.');
  return normalized;
}
function fillShop() {
  shopFields.forEach((key) => {
    const control = $('#shop-form').elements.namedItem(key);
    let value = state.shop[key] || '';
    if (key === 'whatsappNumber' && value && !String(value).startsWith('+')) value = `+${value}`;
    control.value = value;
  });
  state.shopBaseline = JSON.stringify(shopValues());
  formError('#shop-error');
  setText('#shop-save-state', '');
  updateShopIdentity();
}
function makeSlug(value) { return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60); }
$('#create-shop-form').elements.namedItem('name').addEventListener('input', (event) => { if (!state.slugEdited) $('#create-shop-form').elements.namedItem('slug').value = makeSlug(event.target.value); });
$('#create-shop-form').elements.namedItem('slug').addEventListener('input', () => { state.slugEdited = true; });
$('#create-shop-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const button = $('button[type=submit]', form);
  formError('#create-shop-error');
  try {
    const value = shopValues(form);
    value.whatsappNumber = normalizePhone(value.whatsappNumber);
    button.disabled = true;
    button.textContent = 'Creating your shop…';
    const result = await api('/shop', { method: 'POST', body: JSON.stringify(value) });
    state.shop = result.shop || result;
    state.shops = [state.shop];
    selectWorkspacePath(state.shop.slug);
    updateShopSwitcher();
    initializeWorkspace();
    notice('Your shop is ready. Add your first product when you’re ready.');
  } catch (error) { formError('#create-shop-error', error.message); }
  finally { button.disabled = false; button.textContent = 'Create my shop →'; }
});
$('#shop-form').addEventListener('input', () => setText('#shop-save-state', shopDirty() ? 'Unsaved changes' : ''));
$('#shop-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  formError('#shop-error');
  try {
    const value = shopValues();
    value.whatsappNumber = normalizePhone(value.whatsappNumber);
    state.saving = true;
    updateBusy();
    setText('#shop-save-state', 'Saving…');
    const result = await api('/shop', { method: 'PATCH', body: JSON.stringify(value) });
    state.shop = result.shop || result;
    selectWorkspacePath(state.shop.slug);
    const existingIndex = state.shops.findIndex(shop => shop.id === state.shop.id);
    if (existingIndex >= 0) state.shops[existingIndex] = state.shop;
    updateShopSwitcher();
    fillShop();
    setText('#shop-save-state', 'Saved');
  } catch (error) { formError('#shop-error', error.message); setText('#shop-save-state', 'Changes haven’t been saved.'); }
  finally { state.saving = false; updateBusy(); }
});
$('#copy-shop-link').addEventListener('click', async () => {
  const url = new URL(shopPath(), location.origin).href;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(url);
    setText('#copy-status', 'Shop link copied.');
  } catch {
    setText('#copy-status', 'Select and copy the shop link above.');
    const range = document.createRange();
    range.selectNodeContents($('#shop-link-display'));
    const selection = window.getSelection();
    selection.removeAllRanges(); selection.addRange(range);
  }
});

async function loadProducts() {
  if (state.productsLoading) return;
  const version = workspaceVersion;
  state.productsLoading = true;
  show('#collection-loading');
  show('#collection-error', false);
  $('#product-grid').setAttribute('aria-busy', 'true');
  show('#collection-empty', false); show('#search-empty', false);
  try {
    const [data, intakeData] = await Promise.all([api('/products'), api('/intake')]);
    if (version !== workspaceVersion || !state.user || !state.shop) return;
    state.products = Array.isArray(data.products) ? data.products : [];
    state.intakes = new Map((Array.isArray(intakeData.intakes) ? intakeData.intakes : []).map((intake) => [intake.productId, intake]));
    state.productsLoaded = true;
    renderProducts(); recoverFailedCaptures();
  } catch (error) {
    if (version !== workspaceVersion || !state.user) return;
    setText('#collection-error-text', error.message);
    show('#collection-error');
  } finally {
    if (version !== workspaceVersion) return;
    state.productsLoading = false;
    show('#collection-loading', false);
    $('#product-grid').setAttribute('aria-busy', 'false');
  }
}
function appendText(parent, tag, value, className = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = String(value ?? '');
  parent.append(element);
  return element;
}
async function recoverFailedCaptures() {
  const version=workspaceVersion;
  if (reconcilingVersion===version || !state.productsLoaded || !sourcesReady) return;
  reconcilingVersion=version;
  try {
    for (const source of savedPosts) {
      if (version!==workspaceVersion) return;
      if (source.importStatus!=='failed' || state.products.some(product=>productSources(product).includes(source.url))) continue;
      const data=await api('/sources/'+source.id+'/draft',{method:'POST',body:'{}'});
      if (version!==workspaceVersion) return;
      state.intakes.set(data.product.id,data.intake);
      rememberProduct(data.product);
    }
  } catch(error) {
    if (version===workspaceVersion) notice('Some posts still need a draft. Tap Create draft on a post to retry.');
  } finally {if(reconcilingVersion===version) reconcilingVersion=null;}
}
function sourceDraft(source) {
  const photo=source.photos[0];
  return {title:'Instagram post '+(source.order+1), description:source.caption,status:'draft',source,photoMedia:photo,photoMediaId:photo?.id,reelUrl:source.url};
}
async function openSavedDraft(source) {
  const version=workspaceVersion;
  try {
    const data=await api('/sources/'+source.id+'/draft',{method:'POST',body:'{}'});
    if(version!==workspaceVersion) return;
    state.intakes.set(data.product.id,data.intake); rememberProduct(data.product); openEditor(data.product);
  } catch(error) { if(version===workspaceVersion) notice(error.message); }
}
function productSources(product) {
  return [state.intakes.get(product.id)?.sourceUrl,product.reelUrl,...(product.reels || []).map(reel=>reel.url)].filter(Boolean);
}
function renderProducts() {
  const linked=new Set(state.products.flatMap(productSources));
  const collection=[...state.products,...savedPosts.filter(source=>!linked.has(source.url)).map(sourceDraft)];

  ['all', 'draft', 'published', 'archived'].forEach((status) => setText(`#count-${status}`, status === 'all' ? collection.length : collection.filter((product) => product.status === status).length));
  const published = collection.filter((product) => product.status === 'published').length;
  const drafts = collection.filter((product) => product.status === 'draft').length;
  setText('#collection-summary', collection.length ? `${published} live ${published === 1 ? 'piece' : 'pieces'} · ${drafts} private ${drafts === 1 ? 'draft' : 'drafts'}` : 'A home for every piece.');
  $$('[data-filter]').forEach((button) => button.setAttribute('aria-pressed', String(state.filter === button.dataset.filter)));
  const products = collection.filter((product) => (state.filter === 'all' || product.status === state.filter) && [product.title, product.description, product.colour, product.category, product.fabric].some((value) => String(value || '').toLocaleLowerCase().includes(state.query)));
  const grid = $('#product-grid');
  grid.replaceChildren();
  for (const product of products) {
    const card = document.createElement('article'); card.className = 'product-card';
    const cover = document.createElement('button'); cover.className = 'card-cover'; cover.type = 'button';
    cover.setAttribute('aria-label', `Edit ${product.title || 'Untitled product'}`);
    const photo = mediaOf(product, 'photo');
    if (photo?.url) { const image = document.createElement('img'); image.src = photo.url; image.alt = product.title || 'Product cover'; image.loading = 'lazy'; cover.append(image); }
    else { const placeholder = document.createElement('span'); placeholder.className = 'card-placeholder'; appendText(placeholder, 'span', product.videoMediaId ? '▷' : product.reelUrl ? '↗' : '◇'); appendText(placeholder, 'span', product.videoMediaId ? 'Original video' : product.reelUrl ? 'Instagram Reel' : 'Add a cover photo'); cover.append(placeholder); }
    appendText(cover, 'span', product.status === 'published' ? 'LIVE' : product.status === 'archived' ? 'ARCHIVED' : (product.source || (product.status==='draft' && !product.price)) ? 'NEEDS DETAILS' : 'PRIVATE DRAFT', `card-badge ${product.status === 'published' ? 'published' : ''}`);
    if (product.videoMediaId || product.reelUrl) appendText(cover, 'span', product.videoMediaId ? '▷ VIDEO' : '↗ REEL LINK', 'video-pill');
    cover.addEventListener('click', () => product.source ? openSavedDraft(product.source) : openEditor(product));
    card.append(cover);
    const body = document.createElement('div'); body.className = 'card-content';
    if (product.category) appendText(body, 'p', product.category, 'category');
    appendText(body, 'h2', product.title || 'Untitled product');
    const footer = document.createElement('div'); footer.className = 'card-footer';
    appendText(footer, 'p', product.price ? `₹ ${product.price}` : 'Price to be added', 'card-price');
    const edit = appendText(footer, 'button', product.source ? 'Create draft from this post →' : 'Edit →', 'card-edit'); edit.type = 'button'; edit.setAttribute('aria-label', `Edit ${product.title || 'Untitled product'}`); edit.addEventListener('click', () => product.source ? openSavedDraft(product.source) : openEditor(product));
    body.append(footer);
    if (['sold-out', 'sold_out', 'sold out'].includes(String(product.availability).toLowerCase())) appendText(body, 'p', 'Sold out', 'sold-out-note');
    const source=product.source || savedPosts.find(post=>productSources(product).includes(post.url));
    if(source?.importStatus==='failed' && product.status==='draft' && (product.source || state.intakes.get(product.id)?.unitKey==='post')) {
      const retry=appendText(body,'button','Retry AI analysis','text-button');
      retry.type='button';
      retry.onclick=async()=>{
        retry.disabled=true;
        const version=workspaceVersion;
        try {
          const data=await api('/instagram-imports/retry-source/'+source.id,{method:'POST',body:JSON.stringify({requestId:crypto.randomUUID()})});
          if(version!==workspaceVersion) return;
          rememberProfileJob(data.job); notice('Analysis queued for this post. You can keep editing.'); scheduleProfileImportPoll();
        } catch(error) { if(version===workspaceVersion) notice(error.message); } finally {retry.disabled=false;}
      };
    }
    card.append(body); grid.append(card);
  }
  show('#collection-empty', state.productsLoaded && sourcesReady && collection.length === 0);
  show('#search-empty', state.productsLoaded && collection.length > 0 && products.length === 0);
}
$$('[data-filter]').forEach((button) => button.addEventListener('click', () => { state.filter = button.dataset.filter; renderProducts(); }));
$('#product-search').addEventListener('input', (event) => { state.query = event.target.value.trim().toLocaleLowerCase(); renderProducts(); });
$('#clear-search').addEventListener('click', () => { state.filter = 'all'; state.query = ''; $('#product-search').value = ''; renderProducts(); });
$('#retry-products').addEventListener('click', loadProducts);

function profileFormValues() {
  return { profileUrl: $('#instagram-profile-url').value.trim(), limit: $('#instagram-profile-limit').value };
}
function profileImportDirty() {
  return !$('#instagram-profile-panel').hidden && !profileImport.pending && !profileImport.submitting && JSON.stringify(profileFormValues()) !== profileImport.baseline;
}
function normalizedProfile(value) {
  let text = value.trim();
  if (/^@?[A-Za-z0-9._]{1,30}$/.test(text)) text = `https://www.instagram.com/${text.replace(/^@/, '')}/`;
  let url;
  try { url = new URL(text); } catch { throw new Error('Enter your Instagram profile link or @handle.'); }
  const match = /^\/([A-Za-z0-9._]{1,30})\/?$/.exec(url.pathname);
  if (url.protocol !== 'https:' || !['www.instagram.com', 'instagram.com'].includes(url.hostname) || url.port || url.username || url.password || !match || ['p', 'reel', 'reels', 'tv', 'explore', 'accounts', 'direct'].includes(match[1].toLowerCase())) throw new Error('Use an Instagram profile link, rather than a Reel, post or another website.');
  return `https://www.instagram.com/${match[1].toLowerCase()}/`;
}
function stopProfileImportPolling() {
  clearTimeout(profileImport.timer);
  profileImport.timer = null;
  profileImport.controller?.abort();
  profileImport.controller = null;
  profileImport.loading = false;
  profileImport.session += 1;
}
function profileImportSignedOut() {
  workspaceVersion += 1;
  closeSellerInsights();
  stopProfileImportPolling();
  state.user = null; state.shop = null; state.shops = [];
  state.products = []; state.productsLoaded = false; state.productsLoading = false; state.editor = null; state.intakes.clear();
  state.importPlan = null; state.importStop = true; state.importing = false;
  if (state.uploadBatch) state.uploadBatch.stop = true;
  for (const upload of state.uploads.values()) upload.xhr.abort();
  $('#product-grid').replaceChildren();
  clearSavedSources();
  $('#product-form').reset(); $('#shop-form').reset();
  $('#photo-gallery').replaceChildren(); $('#reel-gallery').replaceChildren();
  $('#cover-preview').removeAttribute('src');
  $('#video-preview').pause(); $('#video-preview').removeAttribute('src');
  $('#gallery-image-full').removeAttribute('src');
  if ($('#gallery-image-dialog').open) $('#gallery-image-dialog').close();
  profileImport.job = null; profileImport.capability = null; profileImport.pending = null;
  ['#workspace', '#bottom-nav', '#account-controls', '#onboarding-screen', '#error-screen', '#loading-screen'].forEach(selector => show(selector, false));
  show('#signin-screen'); show('#auth-invite-note', pendingInvitation || Boolean(inviteToken));
  authMode = 'login'; updateAuthMode();
  notice('Sign in again to view your shop and import progress.');
}
function renderProfileImport() {
  const job = profileImport.job;
  const active = ACTIVE_PROFILE_STATES.has(job?.status);
  const locked = profileImport.submitting || active || Boolean(profileImport.pending);
  setText('#open-instagram-import', active ? 'View Instagram import ↗' : savedPosts.length ? '+ Import more' : 'Import from Instagram ↗');
  $('#instagram-profile-url').disabled = locked;
  $('#instagram-profile-limit').disabled = locked;
  $('#start-instagram-profile').disabled = profileImport.submitting || active || !profileImport.capability?.available;
  setText('#start-instagram-profile', profileImport.submitting ? 'Sending import request…' : active ? 'Import in progress' : profileImport.pending ? 'Retry same import request' : 'Prepare private drafts');
  $('#refresh-instagram-status').disabled = profileImport.loading;
  setText('#instagram-worker-status', profileImport.capability?.reason || (profileImport.loading ? 'Checking import availability…' : 'The import connection could not be checked. Try again.'));
  show('#instagram-job-panel', Boolean(job));
  if (!job) return;
  const labels = { queued: 'Queued', collecting: 'Collecting posts', analyzing: 'Analyzing garments', applying: 'Saving drafts', completed: 'Ready to review', failed: 'Stopped', cancelled: 'Cancelled' };
  setText('#instagram-job-state', labels[job.status] || 'Checking status');
  setText('#instagram-job-profile', `@${job.profileHandle || ''} · up to ${job.limit} posts`);
  setText('#instagram-job-message', job.message || (active ? 'Your import is in progress. Products stay private.' : 'Review your collection before publishing.'));
  const count = (key) => Number.isSafeInteger(job[key]) && job[key] >= 0 ? job[key] : 0;
  const collected = count('collected'), analyzed = count('analyzed'), created = count('created'), reused = count('reused'), total = count('total');
  setText('#instagram-job-counts', `${collected} posts collected · ${analyzed} analyzed · ${created} private drafts created · ${reused} existing products kept`);
  const progress = $('#instagram-job-progress');
  if (job.status === 'completed') { progress.max = 1; progress.value = 1; }
  else if (job.status === 'applying' && total) { progress.max = total; progress.value = Math.min(total, created + reused); }
  else if (job.status === 'analyzing' && collected) { progress.max = collected; progress.value = Math.min(collected, analyzed); }
  else progress.removeAttribute('value');
  show('#instagram-job-progress', active || job.status === 'completed');
  formError('#instagram-job-error', typeof job.error === 'string' ? job.error : '');
  show('#cancel-instagram-job', active && job.status !== 'applying');
  $('#cancel-instagram-job').disabled = profileImport.cancelling;
  setText('#cancel-instagram-job', profileImport.cancelling ? 'Cancelling…' : 'Cancel import');
  show('#review-instagram-drafts', created + reused > 0 || job.status === 'completed');
}
function rememberProfileJob(job) {
  if (!job || typeof job.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(job.id) || !['queued', 'collecting', 'analyzing', 'applying', 'completed', 'failed', 'cancelled'].includes(job.status)) throw new Error('The server returned an invalid import status. Check the connection again.');
  const previousCollected = profileImport.job?.collected || 0;
  profileImport.job = job;
  if (Number.isInteger(job.collected) && job.collected > previousCollected) loadSavedSources();
  if (!ACTIVE_PROFILE_STATES.has(job.status) && !profileImport.refreshed.has(job.id)) {
    profileImport.refreshed.add(job.id);
    loadProducts();
    loadSavedSources();
  }
}
function scheduleProfileImportPoll() {
  clearTimeout(profileImport.timer);
  if (state.user && state.shop && !document.hidden && ACTIVE_PROFILE_STATES.has(profileImport.job?.status)) profileImport.timer = setTimeout(loadProfileImports, 4000);
}
async function loadProfileImports() {
  if (!state.user || !state.shop || profileImport.loading) return;
  clearTimeout(profileImport.timer);
  const session = profileImport.session;
  const controller = new AbortController();
  profileImport.controller = controller;
  profileImport.loading = true; renderProfileImport();
  try {
    const data = await api('/instagram-imports', { signal: controller.signal });
    if (session !== profileImport.session) return;
    if (!Array.isArray(data.jobs) || typeof data.capability?.available !== 'boolean' || typeof data.capability?.reason !== 'string') throw new Error('The import connection returned an invalid response.');
    profileImport.capability = data.capability;
    const selected = data.jobs.find((job) => ACTIVE_PROFILE_STATES.has(job.status)) || data.jobs[0];
    if (selected) rememberProfileJob(selected);
    formError('#instagram-profile-error');
    if (profileImport.pending && selected && selected.profileUrl === profileImport.pending.profileUrl && selected.limit === profileImport.pending.limit) profileImport.pending = null;
  } catch (error) {
    if (error.name === 'AbortError' || session !== profileImport.session) return;
    if (error.status === 401) { profileImportSignedOut(); return; }
    profileImport.capability = null;
    formError('#instagram-profile-error', `${error.message} No new import was started.`);
  } finally {
    if (session === profileImport.session) {
      profileImport.loading = false; profileImport.controller = null;
      renderProfileImport(); scheduleProfileImportPoll();
    }
  }
}
$('#open-instagram-import').addEventListener('click', () => {
  if (!canLeave()) return;
  show('#instagram-profile-panel');
  $('#open-instagram-import').setAttribute('aria-expanded', 'true');
  if (!$('#instagram-profile-url').value && state.shop?.instagramHandle) $('#instagram-profile-url').value = `@${state.shop.instagramHandle}`;
  profileImport.baseline = JSON.stringify(profileFormValues());
  loadProfileImports();
  $('#instagram-profile-panel').scrollIntoView({ block: 'start', behavior: 'smooth' });
  $('#instagram-profile-url').focus({ preventScroll: true });
});
$('#close-instagram-import').addEventListener('click', () => {
  if (profileImportDirty() && !window.confirm('Close without starting this import?')) return;
  show('#instagram-profile-panel', false); $('#open-instagram-import').setAttribute('aria-expanded', 'false');
  $('#open-instagram-import').focus();
});
$('#refresh-instagram-status').addEventListener('click', loadProfileImports);
$('#instagram-profile-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (profileImport.submitting || ACTIVE_PROFILE_STATES.has(profileImport.job?.status)) return;
  formError('#instagram-profile-error');
  try {
    if (!profileImport.capability?.available) throw new Error(profileImport.capability?.reason || 'Check the import connection before starting.');
    if (!profileImport.pending) {
      const profileUrl = normalizedProfile($('#instagram-profile-url').value);
      const limit = Number($('#instagram-profile-limit').value);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Choose a whole number of posts between 1 and 100.');
      profileImport.pending = { profileUrl, limit, requestId: crypto.randomUUID() };
    }
    const session = profileImport.session;
    profileImport.submitting = true; renderProfileImport();
    const data = await api('/instagram-imports', { method: 'POST', body: JSON.stringify(profileImport.pending) });
    if (session !== profileImport.session) return;
    rememberProfileJob(data.job);
    profileImport.pending = null;
    profileImport.baseline = JSON.stringify(profileFormValues());
  } catch (error) {
    if (error.status === 401) { profileImportSignedOut(); return; }
    if (error.status >= 400 && error.status < 500) profileImport.pending = null;
    formError('#instagram-profile-error', profileImport.pending ? `${error.message} Retry to recover the same import request; a second job will not be requested.` : error.message);
  } finally { profileImport.submitting = false; renderProfileImport(); scheduleProfileImportPoll(); }
});
$('#cancel-instagram-job').addEventListener('click', async () => {
  const job = profileImport.job;
  if (!job || profileImport.cancelling || !ACTIVE_PROFILE_STATES.has(job.status) || job.status === 'applying') return;
  profileImport.cancelling = true; renderProfileImport();
  try {
    const data = await api(`/instagram-imports/${encodeURIComponent(job.id)}/cancel`, { method: 'POST', body: '{}' });
    rememberProfileJob(data.job); formError('#instagram-profile-error');
  } catch (error) {
    if (error.status === 401) { profileImportSignedOut(); return; }
    formError('#instagram-profile-error', error.message);
  } finally { profileImport.cancelling = false; renderProfileImport(); scheduleProfileImportPoll(); }
});
$('#review-instagram-drafts').addEventListener('click', async () => {
  if (!canLeave()) return;
  state.filter = 'draft'; state.query = ''; $('#product-search').value = '';
  profileImport.baseline = JSON.stringify(profileFormValues());
  navigate('collection', { force: true }); await loadProducts();
  $('#product-grid').scrollIntoView({ block: 'start', behavior: 'smooth' });
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopProfileImportPolling();
  else if (state.user && state.shop) loadProfileImports();
});
window.addEventListener('pagehide', stopProfileImportPolling);

function onlyKeys(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !allowed.includes(key))) throw new Error(`The plan contains an unsupported ${label}.`);
}
function validateIntakePlan(plan) {
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
  onlyKeys(plan, ['schema', 'version', 'batchId', 'shopSlug', 'requiresOwnerReview', 'commercialFacts', 'media', 'requests', 'provenance'], 'manifest field');
  if (plan.schema !== 'rdai.instagram-intake-plan' || plan.version !== 1 || plan.requiresOwnerReview !== true || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,100}$/.test(plan.batchId || '') || !Array.isArray(plan.requests) || !plan.requests.length || plan.requests.length > 100) throw new Error('Choose a version 1 analyzed Instagram intake plan with 1–100 products requiring owner review.');
  if (Object.hasOwn(plan, 'shopSlug') && plan.shopSlug !== state.shop.slug) throw new Error('This plan targets another shop. Choose a plan for your current shop.');
  if (Object.hasOwn(plan, 'commercialFacts') && plan.commercialFacts !== 'unconfirmed') throw new Error('Selling details must remain unconfirmed in an intake plan.');
  if (Object.hasOwn(plan, 'media') && plan.media !== 'source-links-only; upload and review covers separately') throw new Error('The plan must contain source links only.');
  const requestIds = new Set();
  for (const request of plan.requests) {
    onlyKeys(request, ['source', 'draft', 'requestId'], 'request field');
    if (!uuid.test(request.requestId || '') || requestIds.has(request.requestId.toLowerCase())) throw new Error('Every planned product needs a distinct stable request ID.');
    requestIds.add(request.requestId.toLowerCase());
    onlyKeys(request.source, ['kind', 'url', 'unitKey'], 'source field');
    if (request.source.kind !== 'instagram-reel' || typeof request.source.url !== 'string' || !/^https:\/\/www\.instagram\.com\/(reel|p|tv)\/[A-Za-z0-9_-]{5,64}\/$/.test(request.source.url)) throw new Error('The plan contains an invalid canonical Instagram source.');
    if (Object.hasOwn(request.source, 'unitKey') && (typeof request.source.unitKey !== 'string' || !/^[A-Za-z0-9:_-]{1,160}$/.test(request.source.unitKey))) throw new Error('The plan contains an invalid garment unit identity.');
    onlyKeys(request.draft, ['title', 'description', 'colour', 'category','work'], 'draft field');
    for (const [key, value] of Object.entries(request.draft)) {
      const max = { title: 160, description: 2000, colour: 100, category: 100, work:300 }[key];
      if (typeof value !== 'string' || value.length > max || /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new Error('The plan contains invalid descriptive text. HTML, layouts and selling facts are not accepted.');
    }
  }
  if (Object.hasOwn(plan, 'provenance')) {
    if (!Array.isArray(plan.provenance) || plan.provenance.length !== plan.requests.length) throw new Error('The plan source history does not match its products.');
    const provenanceIds = new Set();
    for (const row of plan.provenance) {
      onlyKeys(row, ['requestId', 'itemId', 'sourcePostIds', 'sourceUnitIds', 'requiresOwnerReview', 'coverRequired'], 'source history field');
      if (!uuid.test(row.requestId || '') || !requestIds.has(row.requestId.toLowerCase()) || provenanceIds.has(row.requestId.toLowerCase()) || !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(row.itemId || '') || row.requiresOwnerReview !== true || row.coverRequired !== true) throw new Error('The plan contains invalid source history.');
      provenanceIds.add(row.requestId.toLowerCase());
      for (const ids of [row.sourcePostIds, row.sourceUnitIds]) if (!Array.isArray(ids) || ids.length > 100 || ids.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(id))) throw new Error('The plan contains invalid source identities.');
    }
  }
  // Only this fixed request projection is sent; manifest metadata cannot control rendering or publication.
  return plan.requests.map((request) => ({ source: { ...request.source }, draft: { ...request.draft }, requestId: request.requestId }));
}
function renderImport() {
  const total = state.importPlan?.length || 0;
  const finished = total > 0 && state.importIndex === total;
  $('#intake-plan-file').disabled = state.importing;
  $('#clear-intake-plan').disabled = state.importing;
  $('#start-intake-import').disabled = state.importing || !total || finished;
  setText('#start-intake-import', finished ? 'Import complete' : state.importing ? 'Importing drafts…' : state.importIndex ? 'Resume remaining drafts' : 'Import private drafts');
  show('#pause-intake-import', state.importing);
  setText('#import-target-shop', state.shop?.name || '');
  setText('#import-plan-count', total);
  $('#intake-import-progress').max = total || 1;
  $('#intake-import-progress').value = state.importIndex;
  show('#intake-import-progress', total > 0);
  setText('#import-plan-progress', total ? `${state.importIndex} of ${total} processed · ${state.importCreated} created · ${state.importReused} existing products kept` : 'No requests have been sent.');
  if (finished) setText('#import-plan-progress', `Complete: ${state.importCreated} private drafts created · ${state.importReused} existing products kept. Review each draft before publishing.`);
}
$('#intake-plan-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || state.importing) return;
  const readId = ++state.importFileRead;
  state.importPlan = null; state.importIndex = 0; state.importCreated = 0; state.importReused = 0;
  show('#intake-import-panel'); formError('#intake-import-error'); renderImport();
  try {
    if (!file.size || file.size > 1024 * 1024) throw new Error('Choose an analyzed intake plan no larger than 1 MB.');
    const raw = await file.text();
    if (readId !== state.importFileRead) return;
    let plan;
    try { plan = JSON.parse(raw); } catch { throw new Error('This file is not a valid JSON intake plan.'); }
    const requests = validateIntakePlan(plan);
    state.importPlan = requests;
    setText('#import-plan-name', file.name);
    renderImport();
  } catch (error) { if (readId === state.importFileRead) { formError('#intake-import-error', error.message); setText('#import-plan-name', 'Plan not accepted'); renderImport(); } }
});
$('#clear-intake-plan').addEventListener('click', () => $('#intake-plan-file').click());
$('#pause-intake-import').addEventListener('click', () => { state.importStop = true; setText('#import-plan-progress', 'Stopping after the current draft is recorded…'); });
$('#start-intake-import').addEventListener('click', async () => {
  if (!state.importPlan || state.importing || state.importIndex >= state.importPlan.length) return;
  state.importing = true; state.importStop = false;
  formError('#intake-import-error'); renderImport();
  try {
    while (state.importIndex < state.importPlan.length && !state.importStop) {
      const request = state.importPlan[state.importIndex];
      const result = await api('/intake', { method: 'POST', body: JSON.stringify(request) });
      if (!result.product?.id || !result.intake || typeof result.created !== 'boolean') throw new Error('The backend did not confirm this draft. Retry to recover the same request safely.');
      state.intakes.set(result.product.id, result.intake);
      rememberProduct(result.product);
      if (result.created) state.importCreated += 1; else state.importReused += 1;
      state.importIndex += 1;
      renderImport();
    }
  } catch (error) { formError('#intake-import-error', error.message); }
  finally { state.importing = false; renderImport(); }
});

function normalizeGallery(editor, product) {
  const legacyPhoto = product ? mediaOf({ ...product, photos: undefined }, 'photo') : null;
  const legacyVideo = product ? mediaOf({ ...product, reels: undefined }, 'video') : null;
  editor.photos = (Array.isArray(product?.photos) ? product.photos : legacyPhoto ? [legacyPhoto] : []).filter(photo => photo?.id && safeUrl(photo.url)).map(photo => ({ ...photo, url: safeUrl(photo.url) }));
  editor.reels = (Array.isArray(product?.reels) ? product.reels : legacyVideo || product?.reelUrl ? [{ ...(legacyVideo ? { mediaId: legacyVideo.id, media: legacyVideo } : {}), ...(product?.reelUrl ? { url: product.reelUrl } : {}) }] : []).map(reel => ({ ...(reel.mediaId || reel.media?.id ? { mediaId: reel.mediaId || reel.media.id } : {}), ...(reel.media ? { media: { ...reel.media, url: safeUrl(reel.media.url) } } : {}), ...(reel.url && reelUrl(reel.url) ? { url: reelUrl(reel.url) } : {}) }));
  editor.coverMediaId = editor.photos.some(photo => photo.id === product?.coverMediaId) ? product.coverMediaId : editor.photos.some(photo => photo.id === product?.photoMediaId) ? product.photoMediaId : editor.photos[0]?.id || null;
  syncPrimaryMedia(editor);
}
function syncPrimaryMedia(editor) {
  editor.photoMedia = editor.photos.find(photo => photo.id === editor.coverMediaId) || editor.photos[0] || null;
  editor.coverMediaId = editor.photoMedia?.id || null;
  editor.photoMediaId = editor.coverMediaId;
  editor.videoMedia = editor.reels.find(reel => reel.media)?.media || null;
  editor.videoMediaId = editor.videoMedia?.id || null;
  editor.reelUrl = editor.reels.find(reel => reel.url)?.url || '';
}
function openEditor(product, force = false) {
  if (!force && !canLeave()) return;
  const editor = { ...blankEditor(), ...product };
  normalizeGallery(editor, product);
  state.editor = editor;
  state.sourceMode = editor.photos.length ? 'photos' : editor.videoMediaId ? 'upload' : editor.reelUrl ? 'reel' : 'photos';
  const form = $('#product-form');
  productFields.forEach((key) => {
    let value = editor[key] || (key === 'availability' ? 'in-stock' : key === 'listingType' ? 'sale' : '');
    if (Array.isArray(value)) value = value.join(', ');
    if (key === 'availability' && value && ![...form.elements.namedItem(key).options].some((option) => option.value === value)) {
      const option = document.createElement('option'); option.value = String(value); option.textContent = String(value); form.elements.namedItem(key).append(option);
    }
    form.elements.namedItem(key).value = value;
  });
  rentalFields();
  $('#facts-confirmed').checked = Boolean(editor.factsConfirmed);
  ['#product-error', '#source-error', '#gallery-upload-error'].forEach((selector) => formError(selector));
  $('#reload-product')?.remove();
  $('#review-existing-intake')?.remove();
  setText('#save-state', ''); setText('#cover-frame-note', '');
  $('#video-file').value = ''; $('#cover-file').value = ''; $('#photo-file').value = ''; $('#reel-url').value = '';
  setText('#gallery-message', '');
  setText('#editor-eyebrow', editor.id ? editor.status === 'published' ? 'EDIT PRODUCT · LIVE IN YOUR SHOP' : editor.status === 'archived' ? 'EDIT PRODUCT · ARCHIVED' : 'EDIT PRODUCT · PRIVATE DRAFT' : 'NEW PRODUCT · PRIVATE DRAFT');
  setText('#editor-title', editor.id ? 'Every detail, just right.' : 'Start with the story.');
  setText('#save-product', editor.id && editor.status !== 'draft' ? 'Save changes' : 'Save private draft');
  setText('#publish-product', editor.status === 'published' ? 'Save published product' : 'Publish product ↗');
  show('#publish-product', editor.status !== 'published');
  setText('#privacy-status', editor.status === 'published' ? 'This product is visible in your shop.' : editor.status === 'archived' ? 'Archived products are hidden from your shop.' : 'Only you can see this draft.');
  show('#existing-actions', Boolean(editor.id));
  setText('#archive-product', editor.status === 'archived' ? 'Restore as draft' : 'Archive product');
  setText('#availability-action', editor.availability === 'sold-out' ? 'Mark as in stock' : 'Mark as sold out');
  selectSourceMode(state.sourceMode);
  renderMedia();
  renderProvenance();
  markEditorBaseline();
  state.view = '';
  navigate('editor', { force: true });
  setStep(editor.id ? 'details' : 'source');
  updateBusy();
}
function selectSourceMode(mode) {
  state.sourceMode = mode;
  $('#choose-photos').setAttribute('aria-pressed', String(mode === 'photos'));
  $('#choose-upload').setAttribute('aria-pressed', String(mode === 'upload'));
  $('#choose-reel').setAttribute('aria-pressed', String(mode === 'reel'));
  show('#video-input-panel', mode === 'upload');
  show('#photo-input-panel', mode === 'photos');
  show('#reel-input-panel', mode === 'reel');
}
function setStep(step) {
  state.step = step;
  show('#source-step', step === 'source'); show('#details-step', step === 'details'); show('#editor-actions', step === 'details');
  $(`#${step === 'source' ? 'source-step' : 'details-step'}`).after($('#gallery-panel'));
  ['source', 'details'].forEach((name) => { if (name === step) $(`#step-${name}-label`).setAttribute('aria-current', 'step'); else $(`#step-${name}-label`).removeAttribute('aria-current'); });
  window.scrollTo({ top: 0, behavior: 'instant' });
}
function updateReelLink() {
  const url = reelUrl($('#reel-url').value);
  show('#reel-source-link', Boolean(url));
  if (url) $('#reel-source-link').href = url; else $('#reel-source-link').removeAttribute('href');
}
function renderProvenance() {
  const intake = state.editor?.intake || state.intakes.get(state.editor?.id);
  const pendingSource = state.editor?.intakePayload?.source?.url;
  const url = reelUrl(intake?.sourceUrl || pendingSource || '');
  show('#source-provenance', Boolean(url));
  if (url) {
    setText('#source-provenance-description', intake ? 'Instagram source recorded by the backend. Review the saved draft and confirm your product details before publishing.' : 'This Reel intake has started. Retry with this source to recover the same backend draft.');
    $('#source-provenance-link').href = url;
    $('#source-provenance-link').textContent = 'View original Instagram source ↗';
  }
  $('#reel-url').readOnly = false;
}
function galleryChanged(message = '') {
  syncPrimaryMedia(state.editor);
  rentalFields();
  $('#facts-confirmed').checked = false;
  formError('#product-error');
  setText('#save-state', '');
  if (message) setText('#gallery-message', message);
  renderMedia(); refreshDirty();
}
function galleryButton(label, action, options = {}) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = options.primary ? 'gallery-cover-button' : 'gallery-control';
  button.textContent = label;
  if (options.aria) button.setAttribute('aria-label', options.aria);
  if (options.boundary) button.dataset.boundary = 'true';
  if (options.pressed !== undefined) button.setAttribute('aria-pressed', String(options.pressed));
  button.addEventListener('click', action);
  return button;
}
function moveGalleryItem(group, index, direction) {
  const items = state.editor?.[group];
  const destination = index + direction;
  if (!items || destination < 0 || destination >= items.length || state.uploadBatch || state.saving) return;
  [items[index], items[destination]] = [items[destination], items[index]];
  galleryChanged(`${group === 'photos' ? 'Photo' : 'Video / Reel'} moved to position ${destination + 1}. Save to keep this order.`);
  $(`[data-gallery-group="${group}"][data-gallery-index="${destination}"] .gallery-actions button`)?.focus({ preventScroll: true });
}
function removeGalleryItem(group, index) {
  if (!state.editor || state.uploadBatch || state.saving) return;
  const removed = state.editor[group].splice(index, 1)[0];
  if (group === 'photos' && removed?.id === state.editor.coverMediaId) state.editor.coverMediaId = state.editor.photos[0]?.id || null;
  galleryChanged('Item removed from this product gallery. Save to keep the change.');
}
function showPhotoPreview(photo, index) {
  const dialog = $('#gallery-image-dialog');
  $('#gallery-image-full').src = photo.url;
  setText('#gallery-image-title', `Photo ${index + 1} preview`);
  $('#gallery-image-full').alt = `${state.editor?.title || 'Product'} photo ${index + 1}`;
  dialog.showModal();
  $('#close-gallery-image').focus();
}
function renderGallery() {
  const editor = state.editor;
  if (!editor) return;
  for (const video of $$('#reel-gallery video')) video.pause();
  const photos = $('#photo-gallery'), reels = $('#reel-gallery');
  photos.replaceChildren(); reels.replaceChildren();
  setText('#gallery-count', `${editor.photos.length} photos · ${editor.reels.length} videos / Reels`);
  show('#gallery-empty', !editor.photos.length && !editor.reels.length);
  editor.photos.forEach((photo, index) => {
    const card = document.createElement('article'); card.className = 'gallery-photo-card';
    card.dataset.galleryGroup = 'photos'; card.dataset.galleryIndex = index;
    const preview = document.createElement('button'); preview.type = 'button'; preview.className = 'gallery-photo-preview';
    preview.setAttribute('aria-label', `Preview photo ${index + 1}`);
    const image = document.createElement('img'); image.src = photo.url; image.alt = `Product photo ${index + 1}`; image.loading = 'lazy';
    preview.append(image); preview.addEventListener('click', () => showPhotoPreview(photo, index)); card.append(preview);
    appendText(card, 'p', `Photo ${index + 1}`, 'gallery-item-title');
    const actions = document.createElement('div'); actions.className = 'gallery-actions';
    const isCover = editor.coverMediaId === photo.id;
    actions.append(galleryButton(isCover ? '✓ Cover photo' : 'Use as cover', () => { editor.coverMediaId = photo.id; galleryChanged('Cover photo selected. Save to update the collection.'); }, { primary: true, pressed: isCover, aria: `${isCover ? 'Selected cover:' : 'Use as cover:'} photo ${index + 1}` }));
    const order = document.createElement('div'); order.className = 'gallery-order';
    order.append(galleryButton('↑', () => moveGalleryItem('photos', index, -1), { aria: `Move photo ${index + 1} earlier`, boundary: index === 0 }), galleryButton('↓', () => moveGalleryItem('photos', index, 1), { aria: `Move photo ${index + 1} later`, boundary: index === editor.photos.length - 1 }));
    actions.append(order, galleryButton('Remove', () => removeGalleryItem('photos', index), { aria: `Remove photo ${index + 1}` }));
    card.append(actions); photos.append(card);
  });
  editor.reels.forEach((reel, index) => {
    const card = document.createElement('article'); card.className = 'gallery-reel-card';
    card.dataset.galleryGroup = 'reels'; card.dataset.galleryIndex = index;
    const body = document.createElement('div'); body.className = 'gallery-reel-body';
    appendText(body, 'p', `${reel.mediaId ? 'Video' : 'Reel link'} ${index + 1}`, 'gallery-item-title');
    if (reel.media?.url) {
      const video = document.createElement('video'); video.src = reel.media.url; video.controls = true; video.playsInline = true; video.preload = 'none'; video.setAttribute('aria-label', `Preview uploaded video ${index + 1}`); body.append(video);
    }
    if (reel.url) { const link = document.createElement('a'); link.href = reel.url; link.textContent = 'Open original Reel ↗'; link.className = 'text-link'; link.target = '_blank'; link.rel = 'noopener noreferrer'; body.append(link); }
    const actions = document.createElement('div'); actions.className = 'gallery-actions';
    actions.append(galleryButton('↑', () => moveGalleryItem('reels', index, -1), { aria: `Move video or Reel ${index + 1} earlier`, boundary: index === 0 }), galleryButton('↓', () => moveGalleryItem('reels', index, 1), { aria: `Move video or Reel ${index + 1} later`, boundary: index === editor.reels.length - 1 }), galleryButton('Remove', () => removeGalleryItem('reels', index), { aria: `Remove video or Reel ${index + 1}` }));
    card.append(body, actions); reels.append(card);
  });
  updateBusy();
}
function renderMedia() {
  const editor = state.editor;
  syncPrimaryMedia(editor);
  const videoUrl = safeUrl(editor.videoMedia?.url), preview = $('#video-preview');
  if (videoUrl && preview.getAttribute('src') !== videoUrl) preview.src = videoUrl;
  if (!videoUrl) { preview.pause(); preview.removeAttribute('src'); preview.load(); }
  show('#video-preview-wrap', Boolean(videoUrl));
  const photoUrl = safeUrl(editor.photoMedia?.url);
  if (photoUrl) $('#cover-preview').src = photoUrl; else $('#cover-preview').removeAttribute('src');
  show('#cover-preview-wrap', Boolean(photoUrl));
  show('#whatsapp-reminder', !state.shop.whatsappNumber);
  renderGallery(); updateReelLink();
}
function addReelLink() {
  const input = $('#reel-url'), raw = input.value.trim();
  formError('#source-error');
  if (!raw) return true;
  const url = reelUrl(raw);
  if (!url) { formError('#source-error', 'Enter a valid Instagram Reel or post link starting with https://www.instagram.com/.'); input.focus(); return false; }
  if (state.editor.reels.some(reel => reel.url === url)) { formError('#source-error', 'This Reel is already in the gallery.'); return false; }
  if (state.editor.reels.length >= 12) { formError('#source-error', 'Keep up to 12 uploaded videos and Reel links in one product.'); return false; }
  state.editor.reels.push({ url }); input.value = '';
  galleryChanged('Reel link added. It opens Instagram until you attach an uploaded video.');
  return true;
}
$('#choose-photos').addEventListener('click', () => selectSourceMode('photos'));
$('#choose-upload').addEventListener('click', () => selectSourceMode('upload'));
$('#choose-reel').addEventListener('click', () => selectSourceMode('reel'));
$('#reel-url').addEventListener('input', () => { updateReelLink(); refreshDirty(); });
$('#add-gallery-reel').addEventListener('click', addReelLink);
$('#gallery-add-photos').addEventListener('click', () => $('#photo-file').click());
$('#gallery-add-videos').addEventListener('click', () => $('#video-file').click());
$('#gallery-add-reel-link').addEventListener('click', () => { setStep('source'); selectSourceMode('reel'); $('#reel-url').focus(); });
$$('label.upload-zone[role="button"]').forEach(label => label.addEventListener('keydown', event => {
  if (!['Enter', ' '].includes(event.key)) return;
  event.preventDefault();
  if (label.getAttribute('aria-disabled') !== 'true') document.getElementById(label.htmlFor)?.click();
}));
$('#close-gallery-image').addEventListener('click', () => $('#gallery-image-dialog').close());
$('#gallery-image-dialog').addEventListener('close', () => $('#gallery-image-full').removeAttribute('src'));
$('#continue-details').addEventListener('click', () => {
  formError('#source-error');
  if (!addReelLink()) return;
  if (!state.editor.photos.length && !state.editor.reels.length) { formError('#source-error', 'Add at least one photo, video or Instagram Reel link to continue.'); return; }
  setStep('details'); $('#product-title').focus({ preventScroll: true });
});
$('#edit-source').addEventListener('click', () => setStep('source'));
$('#product-form').addEventListener('input', (event) => {
  if (productFields.includes(event.target.name)) $('#facts-confirmed').checked = false;
  formError('#product-error'); setText('#save-state', ''); refreshDirty();
});
function uploadFile(file, kind) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest(), record = { xhr };
    state.uploads.set(kind, record); updateBusy();
    const finish = () => { if (state.uploads.get(kind) === record) { state.uploads.delete(kind); updateBusy(); } };
    xhr.open('POST', `${API}/uploads`); xhr.timeout = 180000;
    xhr.withCredentials = true;
    if (selectedShopSlug) xhr.setRequestHeader('X-Catalog-Shop', selectedShopSlug);
    xhr.upload.addEventListener('progress', event => { if (event.lengthComputable) $('#gallery-upload-progress').value = Math.round(event.loaded / event.total * 100); });
    xhr.addEventListener('load', () => {
      finish(); let data = {};
      try { data = JSON.parse(xhr.responseText || '{}'); } catch { /* The API error below remains visible. */ }
      if (xhr.status < 200 || xhr.status >= 300) { const error = new Error(errorMessage(data, `Upload failed (${xhr.status}).`)); error.status = xhr.status; if (xhr.status === 401) profileImportSignedOut(); reject(error); return; }
      if (!data.media?.id || !safeUrl(data.media.url) || data.media.kind !== kind) { reject(new Error('The server did not confirm a usable uploaded file.')); return; }
      resolve({ ...data.media, url: safeUrl(data.media.url) });
    });
    xhr.addEventListener('error', () => { finish(); reject(new Error('The upload could not connect. Check your connection and try again.')); });
    xhr.addEventListener('timeout', () => { finish(); reject(new Error('The upload took too long. Please try again.')); });
    xhr.addEventListener('abort', () => { finish(); const error = new Error('Remaining uploads cancelled. Photos and videos already added are still in your gallery.'); error.cancelled = true; reject(error); });
    const form = new FormData(); form.append('file', file); xhr.send(form);
  });
}
function validateFile(file, kind) {
  const types = kind === 'video' ? ['video/mp4'] : ['image/jpeg', 'image/png', 'image/webp'];
  const limit = (kind === 'video' ? 25 : 8) * 1024 * 1024;
  if (!types.includes(file.type)) throw new Error(kind === 'video' ? 'Choose an MP4 video.' : 'Choose a JPG, PNG or WebP image.');
  if (!file.size) throw new Error('This file is empty. Please choose another file.');
  if (file.size > limit) throw new Error(`${kind === 'video' ? 'Videos must be 25 MB or smaller.' : 'Photos must be 8 MB or smaller.'}`);
}
async function extractVideoCover(file, editor, batch) {
  const url = URL.createObjectURL(file), video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto';
  let timer;
  try {
    setText('#gallery-upload-message', 'Choosing a cover frame from your video…');
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Video frame unavailable')), 12000);
      video.addEventListener('error', () => reject(new Error('Video frame unavailable')), { once: true });
      video.addEventListener('loadeddata', () => {
        const time = Number.isFinite(video.duration) && video.duration > 0.2 ? Math.min(1, video.duration / 3) : 0;
        if (time) { video.addEventListener('seeked', resolve, { once: true }); video.currentTime = time; } else resolve();
      }, { once: true });
      video.src = url;
    });
    if (batch.stop || state.editor !== editor || editor.photos.length || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement('canvas'), scale = Math.min(1, 1400 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!blob || batch.stop || state.editor !== editor || editor.photos.length) return;
    const media = await uploadFile(new File([blob], 'video-cover.jpg', { type: 'image/jpeg' }), 'photo');
    if (state.editor !== editor) return;
    editor.photos.push(media); editor.coverMediaId = media.id;
    galleryChanged('A video frame was added as your cover. You can choose another gallery photo instead.');
  } catch (error) {
    if (state.editor === editor && !batch.stop) setText('#gallery-message', 'Your video is in the gallery. Add a photo if you would like a collection cover.');
  } finally { clearTimeout(timer); video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
}
async function acceptFiles(files, kind) {
  files = [...files]; if (!files.length || !state.editor || state.saving || state.uploadBatch) return;
  const editor = state.editor;
  formError('#gallery-upload-error');
  try {
    files.forEach(file => validateFile(file, kind));
    const count = kind === 'photo' ? editor.photos.length : editor.reels.length;
    if (count + files.length > (kind === 'photo' ? 24 : 12)) throw new Error(kind === 'photo' ? 'Keep up to 24 photos in one product gallery.' : 'Keep up to 12 videos and Reel links in one product.');
  } catch (error) { formError('#gallery-upload-error', error.message); return; }
  const batch = { stop: false, editor, added: 0 };
  state.uploadBatch = batch; show('#gallery-upload-state'); updateBusy();
  try {
    for (const [index, file] of files.entries()) {
      if (batch.stop || state.editor !== editor) break;
      setText('#gallery-upload-message', `Uploading ${kind === 'photo' ? 'photo' : 'video'} ${index + 1} of ${files.length}…`);
      $('#gallery-upload-progress').value = 0;
      const media = await uploadFile(file, kind);
      if (state.editor !== editor) break;
      if (kind === 'photo') { editor.photos.push(media); if (!editor.coverMediaId) editor.coverMediaId = media.id; }
      else editor.reels.push({ mediaId: media.id, media });
      batch.added += 1;
      galleryChanged(`${batch.added} of ${files.length} files added. Save the product to keep your gallery.`);
      if (kind === 'video' && !editor.photos.length && !batch.stop) await extractVideoCover(file, editor, batch);
    }
  } catch (error) {
    if (state.editor !== editor) return;
    const message = `${error.message} ${batch.added} of ${files.length} files were added; those files are still available to save.`;
    if (error.cancelled) setText('#gallery-message', message); else formError('#gallery-upload-error', message);
  } finally {
    if (state.uploadBatch === batch) { state.uploadBatch = null; show('#gallery-upload-state', false); updateBusy(); }
    if (state.editor === editor) { renderMedia(); refreshDirty(); }
  }
}
$('#photo-file').addEventListener('change', event => { acceptFiles(event.target.files, 'photo'); event.target.value = ''; });
$('#cover-file').addEventListener('change', event => { acceptFiles(event.target.files, 'photo'); event.target.value = ''; });
$('#video-file').addEventListener('change', event => { acceptFiles(event.target.files, 'video'); event.target.value = ''; });
$('#cancel-gallery-upload').addEventListener('click', () => { if (state.uploadBatch) state.uploadBatch.stop = true; for (const upload of state.uploads.values()) upload.xhr.abort(); });

function publicationError(value) {
  if (!value.title) return 'Add a product name before publishing.';
  if (!value.coverMediaId) return 'Choose a cover photo before publishing.';
  if (!value.price) return 'Enter a price before publishing.';
  return '';
}
function addConflictReload() {
  if ($('#reload-product')) return;
  const button = document.createElement('button'); button.type = 'button'; button.id = 'reload-product'; button.className = 'text-button'; button.textContent = 'Reload the saved version';
  button.addEventListener('click', async () => {
    if (!window.confirm('Reload this product from the server? Your unsaved edits will be lost.')) return;
    try {
      const data = await api('/products');
      const product = data.products?.find((entry) => entry.id === state.editor.id);
      if (!product) throw new Error('This product could not be found. Your edits are still here.');
      state.products = data.products;
      renderProducts();
      openEditor(product, true);
      notice('The latest saved version has been loaded.');
    } catch (error) { formError('#product-error', error.message); }
  });
  $('#product-error').after(button);
}
function rememberProduct(product) {
  const index = state.products.findIndex((entry) => entry.id === product.id);
  if (index === -1) state.products.unshift(product); else state.products[index] = product;
  state.productsLoaded = true;
  renderProducts();
}
function offerExistingIntake(product) {
  setText('#save-state', 'This Instagram source already has a saved product. Review it before making changes. Your new form has not overwritten it.');
  $('#review-existing-intake')?.remove();
  const button = document.createElement('button');
  button.id = 'review-existing-intake'; button.type = 'button'; button.className = 'button secondary'; button.textContent = 'Review existing product →';
  button.addEventListener('click', () => openEditor(product, true));
  $('#save-state').after(button);
}
async function saveProduct(status, overrides = {}) {
  if (!state.editor || state.saving || state.uploads.size || state.uploadBatch) return;
  if ($('#reel-url').value.trim() && !addReelLink()) { setStep('source'); selectSourceMode('reel'); return; }
  formError('#product-error');
  $('#reload-product')?.remove();
  const value = { ...editorValues(), ...overrides, status };
  if (status === 'published') {
    const problem = publicationError(value);
    if (problem) { formError('#product-error', problem); return; }
    if (!state.shop.whatsappNumber) { $('#publish-phone').showModal(); return; }
  }
  const editor = state.editor;
  try {
    state.saving = true; updateBusy(); setText('#save-state', status === 'published' ? 'Saving your published product…' : 'Saving…');
    const primaryReelUrl = value.reels.find(reel => reel.url)?.url;
    if (!editor.id && primaryReelUrl) {
      if (!editor.intakePayload) {
        const draft = {};
        ['title', 'description', 'colour', 'category'].forEach((key) => { if (value[key]) draft[key] = value[key]; });
        editor.intakePayload = { source: { kind: 'instagram-reel', url: primaryReelUrl }, draft, requestId: editor.intakeRequestId };
      }
      renderProvenance();
      setText('#save-state', 'Recording the Instagram source as a private backend draft…');
      const intakeResult = await api('/intake', { method: 'POST', body: JSON.stringify(editor.intakePayload) });
      const intakeProduct = intakeResult.product;
      if (!intakeProduct?.id || !Number.isInteger(intakeProduct.version) || !intakeResult.intake) throw new Error('The backend did not return a saved intake draft. Retry this intake to recover its saved state.');
      state.intakes.set(intakeProduct.id, intakeResult.intake);
      rememberProduct(intakeProduct);
      if (intakeResult.created !== true) { offerExistingIntake(intakeProduct); return; }
      // Retain this identity before PATCH: retrying a failed edit must never repeat intake or create another row.
      editor.id = intakeProduct.id;
      editor.version = intakeProduct.version;
      editor.status = intakeProduct.status;
      editor.intake = intakeResult.intake;
      renderProvenance();
      setText('#save-state', 'Private backend draft recorded. Saving your reviewed product details…');
    }
    if (editor.id) value.version = editor.version;
    const result = await api(editor.id ? `/products/${encodeURIComponent(editor.id)}` : '/products', { method: editor.id ? 'PATCH' : 'POST', body: JSON.stringify(value) });
    const product = result.product || result;
    if (!product.id) throw new Error('The server did not return a saved product. Please reload your collection before trying again.');
    rememberProduct(product);
    openEditor(product, true);
    setStep('details');
    const message = status === 'published' ? 'Published. This product is visible in your shop.' : status === 'archived' ? 'Archived. This product is hidden from your shop.' : 'Private draft saved.';
    setText('#save-state', message);
    notice(message);
  } catch (error) {
    formError('#product-error', error.message);
    setText('#save-state', editor.intake && editor.id ? 'The private backend draft is recorded. Your edited details haven’t been saved yet; retry to update this same draft.' : 'Your changes haven’t been saved. Your edits are still here.');
    if (error.status === 409) addConflictReload();
  } finally { state.saving = false; updateBusy(); }
}
$('#product-form').addEventListener('submit', (event) => { event.preventDefault(); if (state.step === 'source') $('#continue-details').click(); else saveProduct(state.editor.status || 'draft'); });
$('#cancel-phone').onclick=()=>$('#publish-phone').close();
$('#phone-form').onsubmit=async event=>{
  event.preventDefault();
  const button=event.target.querySelector('[type=submit]');
  button.disabled=true;
  try {
    const whatsappNumber=normalizePhone($('#publish-number').value);
    if(!whatsappNumber) throw Error('Enter your WhatsApp number with country code.');
    const data=await api('/shop',{method:'PATCH',body:JSON.stringify({whatsappNumber})});
    state.shop=data.shop; fillShop(); $('#publish-phone').close(); await saveProduct('published');
  } catch(error) {formError('#phone-error',error.message);} finally {button.disabled=false;}
};
function rentalFields() {
  const rental=$('#listing-type').value==='rent';
  setText('#price-label',rental?'Rental price (₹)':'Price (₹)'); show('#deposit-label',rental);
}
$('#listing-type').addEventListener('change',rentalFields);
$('#publish-product').addEventListener('click', () => saveProduct('published'));
$('#archive-product').addEventListener('click', () => saveProduct(state.editor.status === 'archived' ? 'draft' : 'archived'));
$('#availability-action').addEventListener('click', () => {
  const value = state.editor.availability === 'sold-out' ? 'in-stock' : 'sold-out';
  saveProduct(state.editor.status || 'draft', { availability: value });
});
$$('[data-view]').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.view)));
['#collection-add', '#empty-add'].forEach((selector) => $(selector).addEventListener('click', () => navigate('add')));
$('#editor-back').addEventListener('click', () => navigate('collection'));
$('#configure-whatsapp').addEventListener('click', () => navigate('shop'));
$('#retry-session').addEventListener('click', start);
document.addEventListener('seller-auth-expired', profileImportSignedOut);
window.addEventListener('hashchange', () => openInvitation(invitationFromFragment()));
window.addEventListener('beforeunload', (event) => {
  if (currentDirty() || state.uploads.size || state.uploadBatch || state.saving || state.importing) { event.preventDefault(); event.returnValue = ''; }
});
start();
