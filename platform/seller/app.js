const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const API = '/api/platform';
const productFields = ['title', 'description', 'price', 'sizes', 'fabric', 'work', 'availability', 'colour', 'category', 'reelUrl'];
const shopFields = ['name', 'slug', 'instagramHandle', 'whatsappNumber', 'description'];
const state = { user: null, shop: null, products: [], view: 'collection', filter: 'all', query: '', editor: null, editorBaseline: '', shopBaseline: '', uploads: new Map(), saving: false, productsLoading: false, productsLoaded: false, sourceMode: 'upload', step: 'source', slugEdited: false, noticeTimer: null };

function setText(selector, value) { $(selector).textContent = String(value ?? ''); }
function show(selector, visible = true) { $(selector).hidden = !visible; }
function errorMessage(data, fallback) {
  if (typeof data?.error === 'string') return data.error;
  if (typeof data?.error?.message === 'string') return data.error.message;
  if (typeof data?.message === 'string') return data.message;
  return fallback;
}
async function api(path, options = {}) {
  const response = await fetch(`${API}${path}`, { credentials: 'same-origin', ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
  const raw = await response.text();
  let result;
  try { result = raw ? JSON.parse(raw) : {}; } catch { result = {}; }
  if (!response.ok) {
    const error = new Error(errorMessage(result, raw || `Request failed (${response.status}).`));
    error.status = response.status;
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
    return parsed.href;
  } catch { return ''; }
}
function shopPath() { return `/s/${encodeURIComponent(state.shop.slug)}`; }
function mediaOf(product, kind) {
  const entry = product?.[`${kind}Media`];
  if (entry && typeof entry === 'object') return { ...entry, url: safeUrl(entry.url) };
  const url = safeUrl(product?.[`${kind}Url`]);
  return url ? { id: product[`${kind}MediaId`], url } : null;
}
function blankEditor() {
  return { title: '', description: '', price: '', sizes: '', fabric: '', work: '', availability: '', colour: '', category: '', reelUrl: '', photoMediaId: null, videoMediaId: null, photoMedia: null, videoMedia: null, factsConfirmed: false, status: 'draft' };
}
function editorValues() {
  const form = $('#product-form');
  const value = {};
  productFields.forEach((key) => { value[key] = formValue(form, key).trim(); });
  value.factsConfirmed = $('#facts-confirmed').checked;
  value.photoMediaId = state.editor?.photoMediaId || null;
  value.videoMediaId = state.editor?.videoMediaId || null;
  value.status = state.editor?.status || 'draft';
  return value;
}
function shopValues(form = $('#shop-form')) {
  const value = {};
  shopFields.forEach((key) => { value[key] = formValue(form, key).trim(); });
  value.instagramHandle = value.instagramHandle.replace(/^@/, '');
  return value;
}
function editorDirty() { return Boolean(state.editor && JSON.stringify(editorValues()) !== state.editorBaseline); }
function shopDirty() { return Boolean(state.shop && JSON.stringify(shopValues()) !== state.shopBaseline); }
function currentDirty() {
  if (state.user && !state.shop) return ['name', 'slug', 'instagramHandle', 'whatsappNumber'].some((name) => formValue($('#create-shop-form'), name).trim());
  return state.view === 'editor' ? editorDirty() : state.view === 'shop' ? shopDirty() : false;
}
function refreshDirty() { show('#unsaved-indicator', editorDirty()); }
function canLeave() {
  if (state.saving) { notice('Please wait for your changes to finish saving.'); return false; }
  if (state.uploads.size && !window.confirm('A media upload is still in progress. Cancel it and leave this product?')) return false;
  if (currentDirty() && !window.confirm('You have unsaved changes. Leave without saving them?')) return false;
  for (const upload of state.uploads.values()) upload.xhr.abort();
  return true;
}
function markEditorBaseline() { state.editorBaseline = JSON.stringify(editorValues()); refreshDirty(); }
function updateBusy() {
  const busy = state.saving || state.uploads.size > 0;
  ['#save-product', '#publish-product', '#availability-action', '#archive-product'].forEach((selector) => { $(selector).disabled = busy; });
  $('#continue-details').disabled = state.saving || state.uploads.has('video');
  $('#save-shop').disabled = state.saving;
  $('#video-file').disabled = state.saving || state.uploads.has('video');
  $('#cover-file').disabled = state.saving || state.uploads.has('cover');
  $('#remove-cover').disabled = state.saving || state.uploads.has('cover');
  $('#remove-video').disabled = state.saving || state.uploads.has('video');
}
function navigate(view, { force = false } = {}) {
  if (view === state.view && view !== 'add') return;
  if (!force && !canLeave()) return;
  notice('');
  if (view === 'add') { openEditor(null, true); return; }
  if (view !== 'editor') {
    state.editor = null;
    $('#video-preview').pause();
  }
  state.view = view;
  ['collection', 'editor', 'shop'].forEach((name) => show(`#${name}-screen`, name === view));
  $$('[data-view]').forEach((button) => {
    const active = button.dataset.view === view || (view === 'editor' && button.dataset.view === 'add');
    if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  });
  if (view === 'shop') fillShop();
  window.scrollTo({ top: 0, behavior: 'instant' });
  $('#main').focus({ preventScroll: true });
}
async function start() {
  ['loading', 'error', 'signin', 'onboarding'].forEach((name) => show(`#${name}-screen`, name === 'loading'));
  show('#workspace', false);
  show('#bottom-nav', false);
  try {
    const data = await api('/session');
    state.user = data.user || null;
    state.shop = data.shop || null;
    show('#loading-screen', false);
    if (!state.user) { show('#signin-screen'); return; }
    setText('#account-name', state.user.displayName || 'Your account');
    show('#account-name');
    if (!state.shop) { show('#onboarding-screen'); return; }
    initializeWorkspace();
  } catch (error) {
    show('#loading-screen', false);
    setText('#startup-error', error.message);
    show('#error-screen');
  }
}
function initializeWorkspace() {
  show('#onboarding-screen', false);
  show('#workspace');
  show('#bottom-nav');
  state.view = '';
  fillShop();
  updateShopIdentity();
  navigate('collection', { force: true });
  loadProducts();
}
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
  state.productsLoading = true;
  show('#collection-loading');
  show('#collection-error', false);
  $('#product-grid').setAttribute('aria-busy', 'true');
  show('#collection-empty', false); show('#search-empty', false);
  try {
    const data = await api('/products');
    state.products = Array.isArray(data.products) ? data.products : [];
    state.productsLoaded = true;
    renderProducts();
  } catch (error) {
    setText('#collection-error-text', error.message);
    show('#collection-error');
  } finally {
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
function renderProducts() {
  ['all', 'draft', 'published', 'archived'].forEach((status) => setText(`#count-${status}`, status === 'all' ? state.products.length : state.products.filter((product) => product.status === status).length));
  const published = state.products.filter((product) => product.status === 'published').length;
  const drafts = state.products.filter((product) => product.status === 'draft').length;
  setText('#collection-summary', state.products.length ? `${published} live ${published === 1 ? 'piece' : 'pieces'} · ${drafts} private ${drafts === 1 ? 'draft' : 'drafts'}` : 'A home for every piece.');
  $$('[data-filter]').forEach((button) => button.setAttribute('aria-pressed', String(state.filter === button.dataset.filter)));
  const products = state.products.filter((product) => (state.filter === 'all' || product.status === state.filter) && [product.title, product.description, product.colour, product.category, product.fabric].some((value) => String(value || '').toLocaleLowerCase().includes(state.query)));
  const grid = $('#product-grid');
  grid.replaceChildren();
  for (const product of products) {
    const card = document.createElement('article'); card.className = 'product-card';
    const cover = document.createElement('button'); cover.className = 'card-cover'; cover.type = 'button';
    cover.setAttribute('aria-label', `Edit ${product.title || 'Untitled product'}`);
    const photo = mediaOf(product, 'photo');
    if (photo?.url) { const image = document.createElement('img'); image.src = photo.url; image.alt = product.title || 'Product cover'; image.loading = 'lazy'; cover.append(image); }
    else { const placeholder = document.createElement('span'); placeholder.className = 'card-placeholder'; appendText(placeholder, 'span', product.videoMediaId ? '▷' : product.reelUrl ? '↗' : '◇'); appendText(placeholder, 'span', product.videoMediaId ? 'Original video' : product.reelUrl ? 'Instagram Reel' : 'Add a cover photo'); cover.append(placeholder); }
    appendText(cover, 'span', product.status === 'published' ? 'LIVE' : product.status === 'archived' ? 'ARCHIVED' : 'PRIVATE DRAFT', `card-badge ${product.status === 'published' ? 'published' : ''}`);
    if (product.videoMediaId || product.reelUrl) appendText(cover, 'span', product.videoMediaId ? '▷ VIDEO' : '↗ REEL LINK', 'video-pill');
    cover.addEventListener('click', () => openEditor(product));
    card.append(cover);
    const body = document.createElement('div'); body.className = 'card-content';
    if (product.category) appendText(body, 'p', product.category, 'category');
    appendText(body, 'h2', product.title || 'Untitled product');
    const footer = document.createElement('div'); footer.className = 'card-footer';
    appendText(footer, 'p', product.price ? `₹ ${product.price}` : 'Price to be added', 'card-price');
    const edit = appendText(footer, 'button', 'Edit →', 'card-edit'); edit.type = 'button'; edit.setAttribute('aria-label', `Edit ${product.title || 'Untitled product'}`); edit.addEventListener('click', () => openEditor(product));
    body.append(footer);
    if (['sold-out', 'sold_out', 'sold out'].includes(String(product.availability).toLowerCase())) appendText(body, 'p', 'Sold out', 'sold-out-note');
    card.append(body); grid.append(card);
  }
  show('#collection-empty', state.productsLoaded && state.products.length === 0);
  show('#search-empty', state.productsLoaded && state.products.length > 0 && products.length === 0);
}
$$('[data-filter]').forEach((button) => button.addEventListener('click', () => { state.filter = button.dataset.filter; renderProducts(); }));
$('#product-search').addEventListener('input', (event) => { state.query = event.target.value.trim().toLocaleLowerCase(); renderProducts(); });
$('#clear-search').addEventListener('click', () => { state.filter = 'all'; state.query = ''; $('#product-search').value = ''; renderProducts(); });
$('#retry-products').addEventListener('click', loadProducts);

function openEditor(product, force = false) {
  if (!force && !canLeave()) return;
  const editor = { ...blankEditor(), ...product };
  editor.photoMedia = mediaOf(editor, 'photo'); editor.videoMedia = mediaOf(editor, 'video');
  state.editor = editor;
  state.sourceMode = editor.videoMediaId ? 'upload' : editor.reelUrl ? 'reel' : 'upload';
  const form = $('#product-form');
  productFields.forEach((key) => {
    let value = editor[key] ?? '';
    if (Array.isArray(value)) value = value.join(', ');
    if (key === 'availability' && value && ![...form.elements.namedItem(key).options].some((option) => option.value === value)) {
      const option = document.createElement('option'); option.value = String(value); option.textContent = String(value); form.elements.namedItem(key).append(option);
    }
    form.elements.namedItem(key).value = value;
  });
  $('#facts-confirmed').checked = Boolean(editor.factsConfirmed);
  ['#product-error', '#source-error', '#cover-upload-error', '#video-upload-error'].forEach((selector) => formError(selector));
  $('#reload-product')?.remove();
  setText('#save-state', ''); setText('#cover-frame-note', '');
  $('#video-file').value = ''; $('#cover-file').value = '';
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
  markEditorBaseline();
  state.view = '';
  navigate('editor', { force: true });
  setStep(editor.id ? 'details' : 'source');
  updateBusy();
}
function selectSourceMode(mode) {
  state.sourceMode = mode;
  $('#choose-upload').setAttribute('aria-pressed', String(mode === 'upload'));
  $('#choose-reel').setAttribute('aria-pressed', String(mode === 'reel'));
  show('#video-input-panel', mode === 'upload');
  show('#reel-input-panel', mode === 'reel');
}
function setStep(step) {
  state.step = step;
  show('#source-step', step === 'source'); show('#details-step', step === 'details'); show('#editor-actions', step === 'details');
  ['source', 'details'].forEach((name) => { if (name === step) $(`#step-${name}-label`).setAttribute('aria-current', 'step'); else $(`#step-${name}-label`).removeAttribute('aria-current'); });
  window.scrollTo({ top: 0, behavior: 'instant' });
}
function updateReelLink() {
  const url = reelUrl($('#reel-url').value);
  show('#reel-source-link', Boolean(url));
  if (url) $('#reel-source-link').href = url; else $('#reel-source-link').removeAttribute('href');
}
function renderMedia() {
  const editor = state.editor;
  const videoUrl = safeUrl(editor.videoMedia?.url);
  const preview = $('#video-preview');
  if (videoUrl && preview.getAttribute('src') !== videoUrl) preview.src = videoUrl;
  if (!videoUrl) { preview.pause(); preview.removeAttribute('src'); preview.load(); }
  show('#video-preview-wrap', Boolean(videoUrl));
  const photoUrl = safeUrl(editor.photoMedia?.url);
  if (photoUrl) $('#cover-preview').src = photoUrl; else $('#cover-preview').removeAttribute('src');
  show('#cover-preview-wrap', Boolean(photoUrl));
  setText('#cover-upload-label', photoUrl ? 'Choose a different photo' : 'Choose a cover photo');
  show('#whatsapp-reminder', !state.shop.whatsappNumber);
  updateReelLink();
}
$('#choose-upload').addEventListener('click', () => selectSourceMode('upload'));
$('#choose-reel').addEventListener('click', () => selectSourceMode('reel'));
$('#reel-url').addEventListener('input', updateReelLink);
$('#continue-details').addEventListener('click', () => {
  formError('#source-error');
  const value = $('#reel-url').value.trim();
  if (value && !reelUrl(value)) { formError('#source-error', 'Enter a valid Instagram Reel or post link starting with https://www.instagram.com/.'); $('#reel-url').focus(); return; }
  if (!state.editor.videoMediaId && !value && !state.editor.photoMediaId) { formError('#source-error', 'Upload an original video or add an Instagram Reel link to continue.'); return; }
  setStep('details');
  $('#product-title').focus({ preventScroll: true });
});
$('#edit-source').addEventListener('click', () => setStep('source'));
$('#product-form').addEventListener('input', (event) => {
  if (productFields.includes(event.target.name)) $('#facts-confirmed').checked = false;
  formError('#product-error');
  setText('#save-state', '');
  refreshDirty();
});
$('#remove-cover').addEventListener('click', () => { state.editor.photoMediaId = null; state.editor.photoMedia = null; $('#facts-confirmed').checked = false; renderMedia(); refreshDirty(); setText('#cover-frame-note', ''); });
$('#remove-video').addEventListener('click', () => { state.editor.videoMediaId = null; state.editor.videoMedia = null; $('#facts-confirmed').checked = false; renderMedia(); refreshDirty(); });

function uploadFile(file, kind) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const record = { xhr };
    const prefix = kind === 'video' ? 'video' : 'cover';
    state.uploads.set(kind, record);
    formError(`#${prefix}-upload-error`);
    show(`#${prefix}-upload-state`);
    setText(`#${prefix}-upload-message`, `Uploading ${kind === 'video' ? 'video' : 'cover photo'}…`);
    $(`#${prefix}-upload-progress`).value = 0;
    updateBusy();
    const finish = () => { if (state.uploads.get(kind) === record) { state.uploads.delete(kind); show(`#${prefix}-upload-state`, false); updateBusy(); } };
    xhr.open('POST', `${API}/uploads`);
    xhr.timeout = 180000;
    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) {
        const percent = Math.round(event.loaded / event.total * 100);
        $(`#${prefix}-upload-progress`).value = percent;
        setText(`#${prefix}-upload-message`, percent === 100 ? 'Finishing upload…' : `Uploading ${kind === 'video' ? 'video' : 'cover photo'}… ${percent}%`);
      }
    });
    xhr.addEventListener('load', () => {
      finish();
      let data = {};
      try { data = JSON.parse(xhr.responseText || '{}'); } catch { /* Report an unreadable API response below. */ }
      if (xhr.status < 200 || xhr.status >= 300) { const error = new Error(errorMessage(data, xhr.responseText || `Upload failed (${xhr.status}).`)); error.status = xhr.status; reject(error); return; }
      if (!data.media?.id || !safeUrl(data.media.url)) { reject(new Error('The upload response did not include a usable media link. Please try again.')); return; }
      resolve({ ...data.media, url: safeUrl(data.media.url) });
    });
    xhr.addEventListener('error', () => { finish(); reject(new Error('The upload could not connect. Check your connection and try again.')); });
    xhr.addEventListener('timeout', () => { finish(); reject(new Error('The upload took too long. Please try again.')); });
    xhr.addEventListener('abort', () => { finish(); const error = new Error('Upload cancelled. Your previous media is unchanged.'); error.cancelled = true; reject(error); });
    const form = new FormData(); form.append('file', file); xhr.send(form);
  });
}
function validateFile(file, kind) {
  const types = kind === 'video' ? ['video/mp4'] : ['image/jpeg', 'image/png', 'image/webp'];
  const limit = (kind === 'video' ? 25 : 8) * 1024 * 1024;
  if (!types.includes(file.type)) throw new Error(kind === 'video' ? 'Choose an MP4 video.' : 'Choose a JPG, PNG or WebP image.');
  if (!file.size) throw new Error('This file is empty. Please choose another file.');
  if (file.size > limit) throw new Error(`${kind === 'video' ? 'Videos must be 25 MB or smaller.' : 'Cover images must be 8 MB or smaller.'}`);
}
async function acceptFile(file, kind) {
  if (!file) return;
  const editor = state.editor;
  try {
    validateFile(file, kind);
    const media = await uploadFile(file, kind);
    if (state.editor !== editor) return;
    const field = kind === 'video' ? 'video' : 'photo';
    editor[`${field}MediaId`] = media.id;
    editor[`${field}Media`] = media;
    $('#facts-confirmed').checked = false;
    renderMedia(); refreshDirty();
    if (kind === 'video' && !editor.photoMediaId) extractCover(file, editor);
    if (kind === 'cover') setText('#cover-frame-note', 'Your cover photo is ready. Save the product to keep it.');
  } catch (error) {
    if (state.editor !== editor) return;
    if (error.cancelled) { notice(error.message); return; }
    formError(`#${kind === 'video' ? 'video' : 'cover'}-upload-error`, error.message);
  }
}
async function extractCover(file, editor) {
  setText('#cover-frame-note', 'Choosing a frame from your video… You can also upload your own photo.');
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'auto'; video.muted = true; video.playsInline = true;
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Frame preview unavailable')), 12000);
      video.addEventListener('error', () => reject(new Error('Frame preview unavailable')), { once: true });
      video.addEventListener('loadeddata', () => {
        const time = Number.isFinite(video.duration) && video.duration > 0.2 ? Math.min(1, video.duration / 3) : 0;
        if (time) { video.addEventListener('seeked', resolve, { once: true }); video.currentTime = time; } else resolve();
      }, { once: true });
      video.src = url;
    });
    clearTimeout(timeout);
    if (state.editor !== editor || editor.photoMediaId || state.uploads.has('cover')) return;
    if (!video.videoWidth || !video.videoHeight) throw new Error('Frame preview unavailable');
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1400 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Frame preview unavailable');
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!blob) throw new Error('Frame preview unavailable');
    if (state.editor !== editor || editor.photoMediaId || state.uploads.has('cover')) return;
    const media = await uploadFile(new File([blob], 'video-cover.jpg', { type: 'image/jpeg' }), 'cover');
    if (state.editor !== editor || editor.photoMediaId) return;
    editor.photoMediaId = media.id; editor.photoMedia = media;
    $('#facts-confirmed').checked = false;
    renderMedia(); refreshDirty();
    setText('#cover-frame-note', 'A frame from your video is ready. You can replace it with your own photo.');
  } catch (error) {
    if (state.editor === editor && !editor.photoMediaId) setText('#cover-frame-note', error.cancelled ? 'Automatic cover cancelled. You can choose your own photo.' : 'We couldn’t make a cover from this video. You can choose your own photo.');
  } finally { clearTimeout(timeout); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
}
$('#video-file').addEventListener('change', (event) => { acceptFile(event.target.files[0], 'video'); event.target.value = ''; });
$('#cover-file').addEventListener('change', (event) => { acceptFile(event.target.files[0], 'cover'); event.target.value = ''; });
$('#cancel-video-upload').addEventListener('click', () => state.uploads.get('video')?.xhr.abort());
$('#cancel-cover-upload').addEventListener('click', () => state.uploads.get('cover')?.xhr.abort());

function publicationError(value) {
  if (!value.title) return 'Add a product name before publishing.';
  if (!value.videoMediaId && !value.photoMediaId && !value.reelUrl) return 'Add original media or an Instagram Reel link before publishing.';
  const missing = ['price', 'sizes', 'fabric', 'work', 'availability'].filter((key) => !value[key]);
  if (missing.length) return `Add ${missing.join(', ')} before publishing. If there is no added work, describe that in the work / finish field.`;
  if (!value.factsConfirmed) return 'Confirm your product details before publishing.';
  if (!state.shop.whatsappNumber) return 'Add your WhatsApp number in My shop before publishing.';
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
async function saveProduct(status, overrides = {}) {
  if (!state.editor || state.saving || state.uploads.size) return;
  formError('#product-error');
  $('#reload-product')?.remove();
  const value = { ...editorValues(), ...overrides, status };
  if (value.reelUrl && !reelUrl(value.reelUrl)) { formError('#product-error', 'Enter a valid Instagram Reel or post link.'); return; }
  if (status === 'published') {
    const problem = publicationError(value);
    if (problem) { formError('#product-error', problem); return; }
  }
  if (state.editor.id) value.version = state.editor.version;
  const editor = state.editor;
  try {
    state.saving = true; updateBusy(); setText('#save-state', status === 'published' ? 'Saving your published product…' : 'Saving…');
    const result = await api(editor.id ? `/products/${encodeURIComponent(editor.id)}` : '/products', { method: editor.id ? 'PATCH' : 'POST', body: JSON.stringify(value) });
    const product = result.product || result;
    if (!product.id) throw new Error('The server did not return a saved product. Please reload your collection before trying again.');
    const index = state.products.findIndex((entry) => entry.id === product.id);
    if (index === -1) state.products.unshift(product); else state.products[index] = product;
    state.productsLoaded = true;
    renderProducts();
    openEditor(product, true);
    setStep('details');
    const message = status === 'published' ? 'Published. This product is visible in your shop.' : status === 'archived' ? 'Archived. This product is hidden from your shop.' : 'Private draft saved.';
    setText('#save-state', message);
    notice(message);
  } catch (error) {
    formError('#product-error', error.message);
    setText('#save-state', 'Your changes haven’t been saved. Your edits are still here.');
    if (error.status === 409) addConflictReload();
  } finally { state.saving = false; updateBusy(); }
}
$('#product-form').addEventListener('submit', (event) => { event.preventDefault(); if (state.step === 'source') $('#continue-details').click(); else saveProduct(state.editor.status || 'draft'); });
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
window.addEventListener('beforeunload', (event) => {
  if (currentDirty() || state.uploads.size || state.saving) { event.preventDefault(); event.returnValue = ''; }
});
start();
