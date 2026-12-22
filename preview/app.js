import { readStorefrontResponse } from './contract.js';
import { createMetricsTracker } from './metrics.js';

// All structure, controls and styling belong to this frontend. The BFF may
// supply only a validated versioned read model for the URL-selected mode.
const $ = (selector, root = document) => root.querySelector(selector);
const grid = $('#shop-grid');
const overlay = $('#product-modal');
const dialog = $('#product-dialog');
const page = $('#page-content');
const search = $('#shop-search');
const colourFilter = $('#colour-filter');
const videoFilter = $('#video-filter');
let products = [];
let returnFocus = null;
let previousOverflow = '';
let activeVideoCleanup = null;
let activeTryonCleanup = null;
let seller = {};
let metrics = null;
let tryonConfig = { available: false, reason: 'The try-on service is not available right now.' };
const shopMatch = location.pathname.match(/^\/s\/([a-z0-9][a-z0-9-]{0,79})\/?$/i);
const shopSlug = shopMatch ? shopMatch[1] : '';
const isStore = Boolean(shopSlug);
const previewMatch = location.pathname.match(/^\/preview\/([a-f0-9]{64})\/?$/);
const previewToken = previewMatch ? previewMatch[1] : '';
const isPreview = Boolean(previewToken);
const requestedPreview = location.pathname.startsWith('/preview/');
const validStorefrontRoute = isStore || isPreview || location.pathname === '/' || location.pathname === '/index.html';
const tryonJobs = new Map();
const tryonPending = new Set();
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const APPROVED_MEDIA = new RegExp(`^/api/platform/media/${UUID}$`, 'i');
const PREVIEW_MEDIA = isPreview ? new RegExp(`^/api/storefront/v1/previews/${previewToken}/media/${UUID}$`) : null;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_REEL_BYTES = 25 * 1024 * 1024;
const REEL_DOWNLOAD_TIMEOUT_MS = 45_000;

function text(value) {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join('; ');
  if (typeof value === 'object') return Object.entries(value).map(([key, item]) => `${key}: ${text(item)}`).join('; ');
  return String(value).trim();
}

function node(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content != null) element.textContent = content;
  return element;
}

function mediaPath(filename) {
  if (typeof filename !== 'string' || !filename || filename.includes('/') || filename.includes('\\') || filename === '.' || filename === '..') return '';
  return `./media/${encodeURIComponent(filename)}`;
}

function platformMedia(value) {
  // Shop media is published; preview media is scoped to this exact preview URL.
  if (typeof value !== 'string' || !(isPreview ? PREVIEW_MEDIA : APPROVED_MEDIA).test(value)) return '';
  return value;
}

function photoSource(photo) {
  return isStore || isPreview ? platformMedia(photo?.url) : mediaPath(photo?.filename);
}

function reelSource(reel) {
  return isStore || isPreview ? platformMedia(reel?.mediaUrl) : mediaPath(reel?.filename);
}

function photosFor(product) {
  return (Array.isArray(product.photos) ? product.photos : []).filter(photo => photoSource(photo));
}

function reelsFor(product) {
  return (Array.isArray(product.reels) ? product.reels : []).filter(reel => reelSource(reel) || sourceUrl(reel?.url));
}

function sourceUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ['instagram.com', 'www.instagram.com'].includes(url.hostname) && !url.username && !url.password && !url.port && /^\/(reel|p|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) ? url.href : '';
  } catch { return ''; }
}

function priceFor(product) {
  if (isPreview) return 'Product details unconfirmed';
  const price = text(product.price);
  if (product.listingType === 'rent' && price) return `Rent · ₹${price}`;
  return price ? `${price} · confirm with seller` : 'Price on enquiry';
}

function whatsappLink(product, { measurements = false } = {}) {
  if (isPreview) return '';
  const raw = text(seller.whatsappNumber);
  if (!/^\+?[1-9][0-9]{7,14}$/.test(raw)) return '';
  const title = product ? text(product.title) || 'this product' : `${text(seller.name) || 'your store'} collection`;
  const url = new URL(isStore ? `/s/${encodeURIComponent(shopSlug)}` : '/', location.origin);
  if (product) url.hash = text(product.id);
  const message = measurements ? `Hi, please share the measurements for ${title}. ${url.href}` : `Hi, I am interested in ${title}. Please share the details. ${url.href}`;
  return `https://wa.me/${raw.replace(/^\+/, '')}?text=${encodeURIComponent(message)}`;
}

function contactContent(product) {
  const link = whatsappLink(product);
  if (!link) return node('p', 'contact-unavailable', 'WhatsApp is not configured for this store.');
  const anchor = node('a', 'button button-whatsapp', product ? 'Enquire on WhatsApp' : 'Chat on WhatsApp');
  anchor.href = link;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.addEventListener('click', () => metrics?.record('whatsapp-tap', product ? {productId:product.id} : {}));
  return anchor;
}

function card(product, index) {
  const photos = photosFor(product);
  const reels = reelsFor(product);
  const design = product.design || {};
  const article = node('article', 'product-card');
  article.dataset.productId = text(product.id);
  const cover = node('button', 'cover-button');
  cover.type = 'button';
  cover.setAttribute('aria-label', `Explore ${text(product.title) || 'this look'}${reels.length ? `, ${reels.length} ${reels.length === 1 ? 'reel' : 'reels'}` : ''}`);
  if (photos.length) {
    const image = node('img');
    image.src = photoSource(photos[0]);
    image.alt = text(product.title) || 'Outfit from the sample collection';
    image.loading = index < 2 ? 'eager' : 'lazy';
    image.decoding = 'async';
    cover.append(image);
  } else {
    cover.append(node('span', 'cover-placeholder', 'Explore this look'));
  }
  cover.append(node('span', 'image-badge', `LOOK ${String(index + 1).padStart(2, '0')}`));
  if (photos.length > 1) cover.append(node('span', 'photo-badge', `${photos.length} photos`));
  if (reels.length) cover.append(node('span', 'video-badge', `▶ ${reels.length} ${reels.length === 1 ? 'reel' : 'reels'}`));
  const body = node('div', 'product-body');
  body.append(node('p', 'eyebrow', [text(design.colour), text(design.category)].filter(Boolean).join(' / ') || 'THE COLLECTION'));
  body.append(node('h3', '', text(product.title) || 'Untitled look'));
  const description = isStore ? text(product.description) : [text(design.silhouette), text(design.embroidery)].filter(Boolean).join('. ');
  if (description) body.append(node('p', 'product-note', description));
  const foot = node('div', 'product-foot');
  foot.append(node('span', 'price', priceFor(product)));
  const details = node('button', 'text-button', 'View the details');
  details.type = 'button';
  details.setAttribute('aria-label', `Explore ${text(product.title) || 'this look'}`);
  foot.append(details);
  body.append(foot);
  if (whatsappLink(product)) {
    const enquiry = contactContent(product);
    enquiry.classList.add('product-card-enquiry');
    body.append(enquiry);
  }
  article.append(cover, body);
  article.addEventListener('click', event => {
    if (event.target.closest('a')) return;
    openProduct(product, event.target.closest('button') || details);
  });
  return article;
}

function renderProducts() {
  const query = search.value.trim().toLocaleLowerCase();
  const selectedColour = colourFilter.value;
  const filtered = products.filter(product => {
    const searchable = [product.title, ...(isStore ? [product.description, product.fabric, product.work, product.sizes, product.availability] : []), ...Object.values(product.design || {})].map(text).join(' ').toLocaleLowerCase();
    return (!query || searchable.includes(query)) && (!selectedColour || text(product.design?.colour) === selectedColour) && (!videoFilter.checked || reelsFor(product).length > 0);
  });
  grid.replaceChildren(...filtered.map(product => card(product, products.indexOf(product))));
  metrics?.observeCards(grid.querySelectorAll('.product-card'));
  $('#empty-state').hidden = filtered.length !== 0;
  $('#result-count').textContent = `${filtered.length} of ${products.length} ${products.length === 1 ? 'look' : 'looks'}${query || selectedColour || videoFilter.checked ? ' shown' : ' to explore'}`;
  if (isPreview && !products.length) {
    $('#empty-state').hidden = true;
    $('#result-count').textContent = 'No products are ready to show yet. Refresh this preview to check again.';
  }
}

async function reelBlob(source, signal) {
  const url = new URL(source, location.href);
  const approvedSource = isStore || isPreview ? platformMedia(source) : /^\.\/media\/[^/?#]+\.mp4$/i.test(source);
  if (url.origin !== location.origin || url.search || url.hash || !approvedSource) throw new Error('Invalid reel source');
  const response = await fetch(url, { method: 'GET', mode: 'same-origin', credentials: 'omit', signal });
  if (!response.ok) throw new Error('Reel unavailable');
  const declaredSize = Number(response.headers.get('content-length'));
  if (declaredSize > MAX_REEL_BYTES) {
    await response.body?.cancel();
    throw new Error('Reel too large');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Reel unavailable');
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_REEL_BYTES) {
      await reader.cancel();
      throw new Error('Reel too large');
    }
    chunks.push(value);
  }
  const blob = new Blob(chunks, { type: 'video/mp4' });
  if (!size || await blob.slice(4, 8).text() !== 'ftyp') throw new Error('Invalid reel file');
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  return blob;
}

function reelSection(product, reels) {
  const section = node('section', 'reel-section');
  const heading = node('h3', 'section-title', 'See it in motion.');
  heading.id = 'reel-heading';
  section.setAttribute('aria-labelledby', heading.id);
  section.append(heading, node('p', 'section-intro', 'Watch the original reels. Use the player controls to seek, adjust sound or open full screen.'));
  const selector = node('div', 'reel-selector');
  selector.setAttribute('role', 'group');
  selector.setAttribute('aria-label', 'Choose a product reel');
  const frame = node('div', 'reel-player');
  const video = node('video');
  video.controls = true;
  video.playsInline = true;
  video.muted = true;
  video.preload = 'none';
  video.setAttribute('aria-label', `Reel for ${text(product.title)}`);
  frame.append(video);
  const error = node('p', 'reel-error', 'This reel could not play here. Try another reel or open its original source below.');
  error.hidden = true;
  const controls = node('div', 'reel-controls');
  const play = node('button', 'button button-primary reel-play', 'Play reel');
  play.type = 'button';
  play.setAttribute('aria-label', 'Play selected reel');
  const status = node('p', 'reel-status', 'Ready to play.');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const original = node('a', 'source-link', 'View original reel ↗');
  original.target = '_blank';
  original.rel = 'noopener noreferrer';
  const mixed = node('p', 'mixed-notice', 'This reel includes more than one product. Check which outfit is shown before confirming details with the seller.');
  mixed.hidden = true;
  controls.append(play, status, original);
  const buttons = reels.map((reel, index) => {
    const button = node('button', '', `Reel ${index + 1}${reel.mixedProducts ? ' · mixed looks' : ''}`);
    button.type = 'button';
    button.dataset.reelIndex = String(index);
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => selectReel(index));
    return button;
  });
  selector.append(...buttons);
  let selectedSource = '';
  let selectedIndex = 0;
  let generation = 0;
  let controller = null;
  let loadingPromise = null;
  let blobUrl = '';
  let prepared = false;
  let disposed = false;
  function releaseSource() {
    generation += 1;
    controller?.abort();
    controller = null;
    loadingPromise = null;
    prepared = false;
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = '';
  }
  activeVideoCleanup = () => {
    disposed = true;
    releaseSource();
  };
  function playLabel() {
    play.textContent = video.paused ? 'Play reel' : 'Pause reel';
    play.setAttribute('aria-label', video.paused ? 'Play selected reel' : 'Pause selected reel');
  }
  function selectReel(index) {
    selectedIndex = index;
    releaseSource();
    const localSource = reelSource(reels[index]);
    selectedSource = localSource;
    frame.hidden = !localSource;
    play.hidden = !localSource;
    if (localSource) {
      video.src = localSource;
      video.load();
    } else {
      video.removeAttribute('src');
      video.load();
    }
    buttons.forEach((button, buttonIndex) => button.setAttribute('aria-pressed', String(buttonIndex === index)));
    const url = sourceUrl(reels[index].url);
    original.hidden = !url;
    if (url) original.href = url;
    else original.removeAttribute('href');
    mixed.hidden = !reels[index].mixedProducts;
    error.hidden = true;
    status.textContent = localSource ? `Reel ${index + 1} of ${reels.length}. Ready to play.` : `Reel ${index + 1} of ${reels.length}. Open the original source to watch this reel.`;
    play.textContent = 'Play reel';
    play.setAttribute('aria-label', 'Play selected reel');
    play.disabled = false;
    play.removeAttribute('aria-busy');
  }
  async function playPrepared(token) {
    try {
      await video.play();
    } catch {
      if (!disposed && token === generation) status.textContent = 'Reel ready. Tap Play again to start.';
    }
  }
  async function prepareAndPlay() {
    if (disposed || !selectedSource) return;
    if (loadingPromise) return loadingPromise;
    const token = generation;
    if (prepared) return playPrepared(token);
    controller = new AbortController();
    const requestController = controller;
    let timedOut = false;
    const downloadTimer = setTimeout(() => {
      timedOut = true;
      requestController.abort();
    }, REEL_DOWNLOAD_TIMEOUT_MS);
    video.pause();
    video.removeAttribute('src');
    video.load();
    error.hidden = true;
    play.disabled = true;
    play.textContent = 'Loading reel…';
    play.setAttribute('aria-label', 'Loading selected reel');
    play.setAttribute('aria-busy', 'true');
    status.textContent = 'Loading the reel for smooth playback and seeking…';
    loadingPromise = (async () => {
      try {
        const blob = await reelBlob(selectedSource, requestController.signal);
        clearTimeout(downloadTimer);
        if (disposed || token !== generation) return;
        blobUrl = URL.createObjectURL(blob);
        prepared = true;
        video.src = blobUrl;
        video.load();
        await playPrepared(token);
      } catch (cause) {
        if (disposed || token !== generation || (requestController.signal.aborted && !timedOut)) return;
        error.hidden = false;
        error.textContent = timedOut ? 'This reel took too long to load. Try Play again or open the original reel below.' : cause.message === 'Reel too large' ? 'This reel is too large to play in this preview. Open the original reel below.' : 'This reel could not load. Try Play again or open the original reel below.';
        status.textContent = timedOut ? 'Loading timed out. Tap Play to try again.' : 'Reel could not load. You can try again.';
      } finally {
        clearTimeout(downloadTimer);
        if (!disposed && token === generation) {
          controller = null;
          loadingPromise = null;
          play.disabled = false;
          play.removeAttribute('aria-busy');
          playLabel();
        }
      }
    })();
    return loadingPromise;
  }
  play.addEventListener('click', () => {
    if (!video.paused) { video.pause(); return; }
    void prepareAndPlay();
  });
  video.addEventListener('play', () => {
    if (!prepared) {
      video.pause();
      void prepareAndPlay();
      return;
    }
    playLabel();
    status.textContent = video.muted ? 'Playing muted. Use the player controls to seek or turn on sound.' : 'Playing. You can seek using the player controls.';
  });
  video.addEventListener('pause', () => {
    if (!prepared || loadingPromise || disposed) return;
    playLabel();
    if (!video.ended) status.textContent = 'Paused. Press play to continue.';
  });
  video.addEventListener('ended', () => { status.textContent = 'Reel finished. Play it again or choose another reel.'; });
  video.addEventListener('timeupdate', () => { if (!video.paused && video.currentTime > 0.25 && !document.hidden) metrics?.record('reel-play', {productId:product.id,mediaIndex:selectedIndex}); });
  video.addEventListener('error', () => {
    if (!prepared || disposed) return;
    error.hidden = false;
    status.textContent = 'Reel unavailable in the player.';
  });
  section.append(selector, frame, error, controls, mixed);
  selectReel(0);
  return section;
}

function photoSection(product, photos) {
  const section = node('section', 'source-photo-section');
  const title = node('h3', 'section-title', 'Original photos');
  title.id = 'photos-heading';
  section.setAttribute('aria-labelledby', title.id);
  section.append(title, node('p', 'section-intro', 'Explore every angle and take a closer look at the details.'));
  if (!photos.length) {
    section.append(node('p', 'section-intro', 'No still photos are included for this look. See the reels above.'));
    return section;
  }
  const image = node('img', 'source-photo');
  image.src = photoSource(photos[0]);
  image.alt = `${text(product.title)} — source photo 1 of ${photos.length}`;
  image.decoding = 'async';
  image.draggable = false;
  const stage = node('div', 'photo-stage');
  stage.tabIndex = 0;
  stage.setAttribute('role', 'group');
  stage.setAttribute('aria-label', 'Product photo. Use left and right arrow keys to browse.');
  stage.append(image);
  const error = node('p', 'photo-error', 'This photo could not load. Choose another photo or try again later.');
  error.hidden = true;
  const controls = node('div', 'photo-controls');
  const previous = node('button', 'button button-secondary photo-previous', '← Previous');
  const next = node('button', 'button button-secondary photo-next', 'Next →');
  const enlarge = node('button', 'button button-secondary photo-enlarge', 'View details +');
  for (const button of [previous, next, enlarge]) button.type = 'button';
  previous.setAttribute('aria-label', 'Previous product photo');
  next.setAttribute('aria-label', 'Next product photo');
  enlarge.setAttribute('aria-pressed', 'false');
  controls.append(previous, next, enlarge);
  const thumbnails = node('div', 'photo-thumbnails');
  thumbnails.setAttribute('role', 'group');
  thumbnails.setAttribute('aria-label', 'Choose a source photo');
  const count = node('p', 'photo-count', `Photo 1 of ${photos.length}`);
  count.setAttribute('role', 'status');
  count.setAttribute('aria-live', 'polite');
  let selected = 0;
  let zoomed = false;
  function setZoom(value) {
    zoomed = value;
    stage.classList.toggle('is-zoomed', value);
    enlarge.setAttribute('aria-pressed', String(value));
    enlarge.textContent = value ? 'Fit photo −' : 'View details +';
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
  }
  function selectPhoto(index) {
    if (index < 0 || index >= photos.length) return;
    selected = index;
    setZoom(false);
    error.hidden = true;
    image.src = photoSource(photos[index]);
    image.alt = `${text(product.title)} — source photo ${index + 1} of ${photos.length}`;
    count.textContent = `Photo ${index + 1} of ${photos.length}`;
    buttons.forEach((item, buttonIndex) => item.setAttribute('aria-pressed', String(buttonIndex === index)));
    previous.disabled = index === 0;
    next.disabled = index === photos.length - 1;
  }
  const buttons = photos.map((photo, index) => {
    const button = node('button');
    button.type = 'button';
    button.setAttribute('aria-label', `Show source photo ${index + 1} of ${photos.length}`);
    button.setAttribute('aria-pressed', String(index === 0));
    const thumb = node('img');
    thumb.src = photoSource(photo);
    thumb.alt = '';
    thumb.loading = 'lazy';
    button.append(thumb);
    button.addEventListener('click', () => selectPhoto(index));
    return button;
  });
  thumbnails.append(...buttons);
  previous.hidden = next.hidden = photos.length < 2;
  previous.addEventListener('click', () => selectPhoto(selected - 1));
  next.addEventListener('click', () => selectPhoto(selected + 1));
  enlarge.addEventListener('click', () => setZoom(!zoomed));
  image.addEventListener('error', () => { error.hidden = false; });
  image.addEventListener('load', () => { error.hidden = true; });
  stage.addEventListener('keydown', event => {
    if (event.key === 'Escape' && zoomed) { event.preventDefault(); event.stopPropagation(); setZoom(false); }
    else if (!zoomed && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault(); selectPhoto(selected + (event.key === 'ArrowRight' ? 1 : -1));
    }
  });
  let touchStart;
  stage.addEventListener('touchstart', event => { const point = event.touches[0]; touchStart = point && {x:point.clientX,y:point.clientY}; }, {passive:true});
  stage.addEventListener('touchend', event => {
    const point = event.changedTouches[0], start = touchStart; touchStart = null;
    if (!start || !point || zoomed) return;
    const dx = point.clientX - start.x, dy = point.clientY - start.y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) selectPhoto(selected + (dx < 0 ? 1 : -1));
  }, {passive:true});
  section.append(stage, error, thumbnails, controls, count);
  selectPhoto(0);
  return section;
}

function observations(product) {
  const section = node('section', 'observations');
  const heading = node('h3', 'section-title', isStore ? 'Product details' : 'A closer look');
  heading.id = 'observations-heading';
  section.setAttribute('aria-labelledby', heading.id);
  section.append(heading, node('p', 'section-intro', isStore ? 'Published by the store. Ask the seller to confirm fit, included pieces and current availability.' : 'AI observations from the imagery, for exploration. Garment details need seller confirmation.'));
  const design = product.design || {};
  const facts = node('dl', 'detail-facts');
  if (isStore) {
    const fields = [['Description', product.description], ['Security deposit', product.listingType === 'rent' && product.securityDeposit ? '₹' + product.securityDeposit : ''], ['Sizes', product.sizes], ['Fabric', product.fabric], ['Work / detail', product.work], ['Availability', product.availability], ['Colour', design.colour || product.colour], ['Category', design.category || product.category]];
    fields.forEach(([label, item]) => {
      const fact = node('div', 'detail-fact');
      fact.append(node('dt', '', label), node('dd', '', text(item) || 'Ask the seller'));
      facts.append(fact);
    });
    section.append(facts);
    return section;
  }
  const fields = [['Category', 'category'], ['Colour', 'colour'], ['Silhouette', 'silhouette'], ['Neckline', 'neckline'], ['Sleeves', 'sleeves'], ['Embroidery & surface', 'embroidery'], ['Motif placement', 'motifPlacement'], ['Border & hem', 'hem'], ['Drapes / dupattas', 'dupattas']];
  fields.forEach(([label, key]) => {
    const value = text(design[key]);
    if (!value) return;
    const fact = node('div', 'detail-fact');
    fact.append(node('dt', '', label), node('dd', '', value));
    facts.append(fact);
  });
  section.append(facts);
  const uncertainty = node('section', 'uncertainty-panel');
  uncertainty.append(node('h3', '', 'Details to confirm'));
  const uncertainties = Array.isArray(design.uncertainties) ? design.uncertainties.map(text).filter(Boolean) : [text(design.uncertainties)].filter(Boolean);
  if (uncertainties.length) {
    const list = node('ul');
    list.append(...uncertainties.map(item => node('li', '', item)));
    uncertainty.append(list);
  }
  uncertainty.append(node('p', '', 'Confirm the exact colour, fabric, sizing, included pieces, price and availability directly with the seller.'));
  section.append(uncertainty);
  return section;
}

function measurementSection(product) {
  const section = node('section', 'measurement-section');
  section.append(node('h3', 'section-title', 'Measurements & fit'));
  const visual = [['Silhouette', product.design?.silhouette], ['Sleeves', product.design?.sleeves], ['Neckline', product.design?.neckline]].filter(([, value]) => text(value));
  if (visual.length) {
    section.append(node('p', 'measurement-source', 'Visual fit notes · inferred from the photographs'));
    const notes = node('dl', 'measurement-notes');
    for (const [label, value] of visual) { const row = node('div'); row.append(node('dt', '', label), node('dd', '', text(value))); notes.append(row); }
    section.append(notes);
  }
  const dimensions = node('dl', 'measurement-grid');
  const example = product.exampleMeasurementsInches;
  if (example) section.append(node('p', 'measurement-source', 'Example measurements · fictional values for this demo, in inches.'));
  const fields = {bust:'Bust', waist:'Waist', hips:'Hips', blouseLength:'Blouse length', skirtLength:'Skirt length', dupattaLength:'Dupatta length'};
  for (const [key, label] of Object.entries(fields)) {
    const row = node('div');
    row.append(node('dt', '', label), node('dd', '', example ? `${example[key]} in` : 'Unconfirmed'));
    dimensions.append(row);
  }
  section.append(dimensions);
  const link = whatsappLink(product, { measurements: true });
  if (link) { const ask = node('a', 'button button-outline', 'Ask for measurements'); ask.href = link; ask.target = '_blank'; ask.rel = 'noopener noreferrer'; section.append(ask); }
  return section;
}

function requestId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = bytes[6] & 15 | 64;
  bytes[8] = bytes[8] & 63 | 128;
  return [...bytes].map((value, index) => `${[4, 6, 8, 10].includes(index) ? '-' : ''}${value.toString(16).padStart(2, '0')}`).join('');
}

async function apiJson(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', mode: 'same-origin', ...options });
  if (response.ok && response.status === 204) return {};
  let data;
  try { data = await response.json(); } catch { throw new Error('The service returned an unreadable response. Please try again.'); }
  if (!response.ok) {
    const error = new Error(text(data.error?.message || data.error || data.message) || 'The request could not be completed. Please try again.');
    error.status = response.status;
    throw error;
  }
  return data;
}

async function validPhoto(file) {
  const type = file.type.toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) return false;
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  return (type === 'image/jpeg' && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    || (type === 'image/png' && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value))
    || (type === 'image/webp' && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP');
}

function fileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('This photo could not be read. Choose it again.'));
    reader.readAsDataURL(file);
  });
}

function tryonSection(product) {
  const section = node('section', 'tryon-section');
  const heading = node('h3', 'section-title', 'Try this on');
  heading.id = 'tryon-heading';
  section.setAttribute('aria-labelledby', heading.id);
  section.append(heading, node('p', 'section-intro', 'Create an AI preview with your photo. It can change garment details and does not guarantee fit.'));
  const sourceAvailable = photosFor(product).length > 0;
  const serviceAvailable = tryonConfig.available === true && sourceAvailable;
  const unavailable = !sourceAvailable ? 'A published product photo is needed for try-on.' : text(tryonConfig.reason) || 'The connected Mac is not available for try-on right now.';
  const availability = node('p', 'tryon-availability', serviceAvailable ? 'Runs through the connected Mac using ChatGPT. The Mac must remain online. Requests can queue; a preview usually takes a few minutes and may take longer than 5 minutes.' : unavailable);
  section.append(availability);
  const form = node('div', 'tryon-form');
  const fileLabel = node('label', 'photo-picker');
  fileLabel.append(node('span', '', 'Choose your photo'));
  const fileInput = node('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/jpeg,image/png,image/webp';
  fileInput.disabled = !serviceAvailable;
  fileLabel.append(fileInput);
  const maxBytes = Math.min(MAX_PHOTO_BYTES, Number(tryonConfig.maxPhotoBytes) || MAX_PHOTO_BYTES);
  const help = node('p', 'tryon-help', `JPG, PNG or WebP · up to ${Math.round(maxBytes / 1024 / 1024)} MiB. Use a clear, front-facing photo of yourself.`);
  const preview = node('img', 'tryon-photo-preview');
  preview.alt = 'Your selected photo, before upload';
  preview.hidden = true;
  const privacy = node('p', 'tryon-privacy', 'Your photo is sent only when you press Create my try-on. It goes to the store’s try-on service and its connected Mac for processing with ChatGPT. Access expires after 24 hours. Stored-image cleanup can wait for the Mac to reconnect. Use Remove below to request removal sooner; a running generation may already be processing your photo.');
  const memoryNotice = node('p', 'tryon-help', 'Try-on requests require ChatGPT sign in. Request access stays in this page’s memory. Refreshing or leaving this page loses access to its progress and removal controls.');
  const signin = node('a', 'tryon-signin', 'Sign in with ChatGPT ↗');
  signin.href = `/signin-with-chatgpt?return_to=${encodeURIComponent(`/s/${shopSlug}`)}`;
  signin.target = '_top';
  signin.hidden = tryonConfig.requiresSignIn !== true;
  const consentLabel = node('label', 'tryon-consent');
  const consent = node('input');
  consent.type = 'checkbox';
  consent.disabled = !serviceAvailable;
  consentLabel.append(consent, node('span', '', 'I consent to this photo being processed for an AI try-on. I am the person pictured or have their permission.'));
  const submit = node('button', 'button button-primary', 'Create my try-on');
  submit.type = 'button';
  submit.disabled = true;
  form.append(fileLabel, help, preview, privacy, memoryNotice, signin, consentLabel, submit);
  const status = node('p', 'tryon-status', serviceAvailable ? 'Choosing a photo does not upload it or start a try-on.' : 'Try-on is currently unavailable. You can still enquire with the seller.');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const result = node('img', 'tryon-result');
  result.alt = `AI try-on preview of ${text(product.title)}. This is not a fit guarantee.`;
  result.hidden = true;
  const actions = node('div', 'tryon-actions');
  const check = node('button', 'button button-outline', 'Check again');
  check.type = 'button';
  check.hidden = true;
  const remove = node('button', 'button button-outline', 'Cancel and remove my photo');
  remove.type = 'button';
  remove.hidden = true;
  actions.append(check, remove);
  section.append(form, status, result, actions);
  let selectedFile = null;
  let localUrl = '';
  let resultUrl = '';
  const productKey = text(product.id);
  let pending = tryonPending.has(productKey);
  let disposed = false;
  let fileGeneration = 0;
  let timer = null;
  let pollController = null;
  let pollCount = 0;
  let pollingGeneration = 0;
  let currentRequestId = '';
  let job = tryonJobs.get(text(product.id)) || null;

  const revokeLocal = () => {
    if (localUrl) URL.revokeObjectURL(localUrl);
    localUrl = '';
    preview.removeAttribute('src');
    preview.hidden = true;
  };
  const stopPolling = () => {
    pollingGeneration += 1;
    clearTimeout(timer);
    timer = null;
    pollController?.abort();
    pollController = null;
  };
  const updateSubmit = () => { submit.disabled = !serviceAvailable || !selectedFile || !consent.checked || pending || Boolean(job); };
  const jobPath = () => `/api/platform/tryon/${encodeURIComponent(job.id)}`;
  const tokenHeaders = () => ({ 'X-Tryon-Token': job.token });
  const expiresMessage = () => job.expiresAt && Number.isFinite(Date.parse(job.expiresAt)) ? ` Available until ${new Date(job.expiresAt).toLocaleString()}.` : '';

  async function loadResult(generation) {
    const expected = `${jobPath()}/result`;
    if (job.resultUrl !== expected) throw new Error('The service did not provide a valid result. You can check again or remove this request.');
    const response = await fetch(expected, { credentials: 'omit', mode: 'same-origin', headers: tokenHeaders(), signal: pollController?.signal });
    if (!response.ok) throw new Error('The preview could not be loaded. Check again to retry.');
    const blob = await response.blob();
    if (!blob.size || !['image/jpeg', 'image/png', 'image/webp'].includes(blob.type.split(';')[0].toLowerCase())) throw new Error('The service did not return a supported preview image.');
    if (disposed || generation !== pollingGeneration) return;
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = URL.createObjectURL(blob);
    result.src = resultUrl;
    result.hidden = false;
    status.textContent = `Your AI preview is ready. Colour, garment details and fit may differ.${expiresMessage()}`;
    check.hidden = true;
  }

  async function poll() {
    if (disposed || !job) return;
    stopPolling();
    const generation = pollingGeneration;
    check.hidden = true;
    check.disabled = true;
    pollController = new AbortController();
    const requestController = pollController;
    const timeout = setTimeout(() => requestController.abort(), 30_000);
    try {
      const data = await apiJson(jobPath(), { headers: tokenHeaders(), signal: requestController.signal });
      if (disposed || generation !== pollingGeneration) return;
      if (data.id !== job.id || !['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(data.status)) throw new Error('The request status could not be read.');
      Object.assign(job, data, { token: job.token });
      remove.hidden = false;
      remove.textContent = ['queued', 'running'].includes(job.status) ? 'Cancel and remove my photo' : 'Remove my photo and result';
      if (job.status === 'succeeded') {
        await loadResult(generation);
      } else if (job.status === 'failed' || job.status === 'cancelled') {
        status.textContent = job.status === 'cancelled' ? 'This try-on was cancelled. Remove this request before starting another.' : `The try-on could not finish. ${text(job.error?.message || job.error) || 'Please remove this request before trying again.'}`;
      } else {
        pollCount += 1;
        const elapsed = Math.floor((Date.now() - (job.submittedAt || Date.now())) / 1000 / 60);
        status.textContent = job.status === 'queued' ? 'Your request is queued for the connected Mac. It will run when the Mac service is available.' : 'Your try-on is being created with ChatGPT on the connected Mac.';
        if (elapsed >= 5) status.textContent += ' It has taken more than 5 minutes. Keep waiting or cancel your request.';
        if (pollCount < 90) timer = setTimeout(() => void poll(), 5000);
        else {
          status.textContent += ' Automatic checks have paused. Use Check again for an update; this will not submit another try-on.';
          check.hidden = false;
        }
      }
    } catch (cause) {
      if (!disposed && generation === pollingGeneration) {
        if (cause.status === 410) {
          tryonJobs.delete(productKey);
          job = null;
          if (resultUrl) URL.revokeObjectURL(resultUrl);
          resultUrl = '';
          result.removeAttribute('src');
          result.hidden = true;
          form.hidden = false;
          consent.checked = false;
          currentRequestId = '';
          remove.hidden = true;
          check.hidden = true;
          status.textContent = 'This request has expired and its preview can no longer be accessed. Choose a photo and consent again to request a new try-on.';
          updateSubmit();
        } else {
          status.textContent = requestController.signal.aborted ? 'The status check timed out. Your request may still be running. Check again; a new try-on will not be submitted.' : text(cause.message) || 'The status could not be checked. Your request may still be running.';
          check.hidden = false;
        }
      }
    } finally {
      clearTimeout(timeout);
      if (!disposed && generation === pollingGeneration) check.disabled = false;
    }
  }

  function showJob() {
    const moveFocus = form.contains(document.activeElement);
    form.hidden = true;
    remove.hidden = false;
    remove.textContent = ['queued', 'running'].includes(job.status) ? 'Cancel and remove my photo' : 'Remove my photo and result';
    status.textContent = 'Your try-on request is saved in this page. Checking its progress…';
    updateSubmit();
    if (moveFocus) remove.focus();
    void poll();
  }

  fileInput.addEventListener('change', async () => {
    const generation = ++fileGeneration;
    selectedFile = null;
    currentRequestId = '';
    consent.checked = false;
    revokeLocal();
    updateSubmit();
    const file = fileInput.files?.[0];
    if (!file) { status.textContent = 'No photo selected. Nothing has been uploaded.'; return; }
    if (!file.size || file.size > maxBytes) {
      status.textContent = `Choose a non-empty photo smaller than ${Math.round(maxBytes / 1024 / 1024)} MiB. Nothing has been uploaded.`;
      fileInput.value = '';
      return;
    }
    let valid = false;
    try { valid = await validPhoto(file); } catch { /* An unreadable file is rejected below. */ }
    if (disposed || generation !== fileGeneration) return;
    if (!valid) {
      status.textContent = 'Choose a valid JPG, PNG or WebP image. Nothing has been uploaded.';
      fileInput.value = '';
      return;
    }
    localUrl = URL.createObjectURL(file);
    preview.src = localUrl;
    preview.hidden = false;
    status.textContent = 'Checking your photo on this device. Nothing has been uploaded.';
    try {
      await preview.decode();
    } catch {
      if (!disposed && generation === fileGeneration) {
        fileInput.value = '';
        revokeLocal();
        status.textContent = 'This image could not be opened. Choose a different photo. Nothing has been uploaded.';
      }
      return;
    }
    if (disposed || generation !== fileGeneration) return;
    selectedFile = file;
    status.textContent = 'Photo selected on your device. Review the consent and press Create my try-on to upload it.';
    updateSubmit();
  });
  result.addEventListener('error', () => {
    if (disposed || !job || !resultUrl) return;
    result.hidden = true;
    status.textContent = 'The preview image could not be displayed. Check again to reload it, or remove this request.';
    check.hidden = false;
  });
  consent.addEventListener('change', updateSubmit);
  submit.addEventListener('click', async () => {
    if (!serviceAvailable || !selectedFile || !consent.checked || pending || job) return;
    pending = true;
    tryonPending.add(productKey);
    const file = selectedFile;
    currentRequestId ||= requestId();
    updateSubmit();
    submit.textContent = 'Sending your request…';
    status.textContent = 'Uploading your photo and requesting a try-on…';
    fileInput.disabled = true;
    consent.disabled = true;
    try {
      const dataUrl = await fileDataUrl(file);
      if (disposed) return;
      const data = await apiJson('/api/platform/tryon', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopSlug, productId: text(product.id), photo: { dataUrl, fileName: file.name.slice(0, 160) }, consent: true, requestId: currentRequestId }),
      });
      if (!new RegExp(`^${UUID}$`, 'i').test(data.id) || typeof data.token !== 'string' || !data.token || !['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(data.status)) throw new Error('The request could not be confirmed. Try again with the same photo to check the submission.');
      job = { id: data.id, token: data.token, status: data.status, submittedAt: Date.now() };
      tryonJobs.set(text(product.id), job);
      selectedFile = null;
      if (!disposed) {
        revokeLocal();
        fileInput.value = '';
        showJob();
      }
    } catch (cause) {
      if (!disposed) {
        status.textContent = cause.status === 401 ? 'Sign in with ChatGPT to request a try-on. Your photo has not been queued.' : `${text(cause.message)} No automatic retry has been made.`;
        if (cause.status === 401) signin.hidden = false;
      }
    } finally {
      pending = false;
      tryonPending.delete(productKey);
      if (!disposed) {
        submit.textContent = 'Create my try-on';
        fileInput.disabled = !serviceAvailable;
        consent.disabled = !serviceAvailable;
        updateSubmit();
      }
      document.dispatchEvent(new CustomEvent('tryon-job-change', { detail: { productKey, owner: section } }));
    }
  });
  const observeSubmission = event => {
    if (disposed || event.detail.productKey !== productKey || event.detail.owner === section || job) return;
    pending = tryonPending.has(productKey);
    job = tryonJobs.get(productKey) || null;
    fileInput.disabled = !serviceAvailable || pending;
    consent.disabled = !serviceAvailable || pending;
    if (job) showJob();
    else if (!pending) status.textContent = 'The previous submission was not confirmed. Select a photo to try again.';
    updateSubmit();
  };
  document.addEventListener('tryon-job-change', observeSubmission);
  check.addEventListener('click', () => { pollCount = 0; void poll(); });
  remove.addEventListener('click', async () => {
    if (!job || remove.disabled) return;
    stopPolling();
    remove.disabled = true;
    check.disabled = true;
    status.textContent = 'Removing your request, photo and result…';
    try {
      await apiJson(jobPath(), { method: 'DELETE', headers: tokenHeaders() });
      tryonJobs.delete(text(product.id));
      job = null;
      if (disposed) return;
      if (resultUrl) URL.revokeObjectURL(resultUrl);
      resultUrl = '';
      result.removeAttribute('src');
      result.hidden = true;
      remove.hidden = true;
      check.hidden = true;
      form.hidden = false;
      consent.checked = false;
      currentRequestId = '';
      status.textContent = 'Your request has been removed. Choose a photo and consent again to start a new try-on.';
      updateSubmit();
      fileInput.focus();
    } catch (cause) {
      if (!disposed) { status.textContent = `The request could not be removed. ${text(cause.message)}`; check.hidden = false; }
    } finally {
      if (!disposed) { remove.disabled = false; check.disabled = false; }
    }
  });
  activeTryonCleanup = () => {
    disposed = true;
    fileGeneration += 1;
    stopPolling();
    revokeLocal();
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = '';
    selectedFile = null;
    document.removeEventListener('tryon-job-change', observeSubmission);
  };
  if (pending) {
    fileInput.disabled = true;
    consent.disabled = true;
    status.textContent = 'Your request is still being submitted. Please wait; another try-on will not be submitted.';
  }
  if (job) showJob();
  return section;
}

function openProduct(product, trigger) {
  metrics?.record('product-open', {productId:product.id});
  activeVideoCleanup?.();
  activeVideoCleanup = null;
  activeTryonCleanup?.();
  activeTryonCleanup = null;
  returnFocus = trigger;
  const title = text(product.title) || 'A look from the collection';
  $('#dialog-title').textContent = title;
  $('#dialog-category').textContent = [text(product.design?.colour), text(product.design?.category)].filter(Boolean).join(' / ') || 'THE COLLECTION';
  $('#dialog-price').textContent = priceFor(product);
  const content = $('#dialog-content');
  const reels = reelsFor(product);
  const children = [];
  if (reels.length) children.push(reelSection(product, reels));
  const details = node('div', 'detail-layout');
  details.append(photoSection(product, photosFor(product)), observations(product));
  children.push(details);
  children.push(measurementSection(product));
  if (isStore) children.push(tryonSection(product));
  content.replaceChildren(...children);
  const contact = $('#product-contact');
  contact.hidden = !whatsappLink(product);
  if (!contact.hidden) contact.replaceChildren(contactContent(product));
  overlay.hidden = false;
  page.inert = true;
  previousOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  dialog.scrollTop = 0;
  $('#dialog-close').focus();
}

function closeProduct() {
  if (overlay.hidden) return;
  activeVideoCleanup?.();
  activeVideoCleanup = null;
  activeTryonCleanup?.();
  activeTryonCleanup = null;
  overlay.hidden = true;
  page.inert = false;
  document.body.style.overflow = previousOverflow;
  $('#dialog-content').replaceChildren();
  if (returnFocus?.isConnected) returnFocus.focus();
  returnFocus = null;
}

$('#dialog-close').addEventListener('click', closeProduct);
overlay.addEventListener('click', event => { if (event.target === overlay) closeProduct(); });
dialog.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); closeProduct(); return; }
  if (event.key !== 'Tab') return;
  const focusable = [...dialog.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), video[controls], [tabindex="0"]')].filter(element => !element.hidden && element.getClientRects().length);
  const first = focusable[0];
  const last = focusable.at(-1);
  if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
});
document.addEventListener('focusin', event => {
  if (!overlay.hidden && !dialog.contains(event.target)) $('#dialog-close').focus();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !overlay.hidden) { event.preventDefault(); closeProduct(); }
});
search.addEventListener('input', renderProducts);
colourFilter.addEventListener('change', renderProducts);
videoFilter.addEventListener('change', renderProducts);
$('#clear-filters').addEventListener('click', () => {
  search.value = '';
  colourFilter.value = '';
  videoFilter.checked = false;
  renderProducts();
  search.focus();
});

function openLinkedProduct() {
  if (isPreview) return;
  let id = ''; try { id = decodeURIComponent(location.hash.slice(1)); } catch { return; }
  const product = products.find(item => text(item.id) === id);
  const trigger = [...grid.querySelectorAll('.product-card')].find(item => item.dataset.productId === id)?.querySelector('.cover-button');
  if (product && trigger) openProduct(product, trigger);
}
window.addEventListener('hashchange', openLinkedProduct);

async function init() {
  try {
    if (requestedPreview) {
      document.querySelectorAll('.seller-signin').forEach(link => { link.hidden = true; });
      $('#preview-label').textContent = 'CATALOGUE PREVIEW';
      $('#hero-title').textContent = 'Opening the collection';
      $('#hero-description').textContent = 'Loading the photographs and films.';
    }
    if (!validStorefrontRoute) throw new Error('Unknown storefront route');
    const endpoint = isPreview ? `/api/storefront/v1/previews/${previewToken}` : isStore ? `/api/storefront/v1/shops/${encodeURIComponent(shopSlug)}` : '/api/storefront/v1/demo?measurements=example';
    const response = await fetch(endpoint, { method: 'GET', credentials: 'omit', mode: 'same-origin', redirect: 'error' });
    // Validate the entire read model before any server data reaches the fixed UI.
    const catalogue = await readStorefrontResponse(response, { mode: isPreview ? 'preview' : isStore ? 'shop' : 'demo', slug: shopSlug, previewToken });
    products = catalogue.products;
    seller = catalogue.shop;
    tryonConfig = catalogue.capabilities.tryOn;
    const sellerName = text(seller.name);
    const handle = text(seller.instagramHandle);
    $('#seller-handle').textContent = handle ? (handle.startsWith('@') ? handle : `@${handle}`) : sellerName || 'THE COLLECTION';
    const storeName = sellerName || 'The collection';
    document.body.classList.add('seller-catalogue');
    document.title = `${storeName} — The collection`;
    document.querySelectorAll('.brand').forEach(brand => {
      brand.textContent = storeName;
      brand.href = isStore ? `/s/${encodeURIComponent(shopSlug)}` : isPreview ? location.pathname : '/';
      brand.setAttribute('aria-label', `${storeName} collection home`);
    });
    $('#seller-handle').hidden = !/^[A-Za-z0-9._]{1,30}$/.test(handle.replace(/^@/, ''));
    if (!$('#seller-handle').hidden) $('#seller-handle').href = `https://www.instagram.com/${encodeURIComponent(handle.replace(/^@/, ''))}/`;
    $('#hero-eyebrow').textContent = storeName.toUpperCase();
    $('#hero-title').replaceChildren(document.createTextNode('For every'), node('br'), node('em', '', 'beautiful occasion.'));
    $('#hero-description').textContent = 'Discover the colours, the craftsmanship and the details. Explore every look through original photographs and films.';
    $('#hero-image-label').textContent = 'THE OCCASION EDIT';
    $('#preview-label').textContent = 'THE COLLECTION';
    $('#footer-description').textContent = 'Discover the details. Find your next look.';
    $('#footer-label').textContent = handle ? `@${handle.replace(/^@/, '')}` : 'THE COLLECTION';
    document.querySelector('meta[name="description"]').content = `Explore ${storeName}’s collection through original photographs and films.`;
    if (whatsappLink()) {
      document.body.classList.add('has-store-contact');
      $('#store-contact').replaceChildren(contactContent());
      $('#store-contact').hidden = false;
    }
    if (isStore) {
      document.body.classList.add('storefront');
      $('#preview-label').textContent = 'SHOP THE COLLECTION';
      $('#hero-title').replaceChildren(document.createTextNode(storeName), node('br'), node('em', '', 'The collection.'));
      $('#hero-description').textContent = text(seller.description) || 'Explore the collection, see the details, and enquire directly with the store.';
      $('#hero-image-label').textContent = 'THE COLLECTION';
      $('#hero-product-count + span').textContent = 'Photos & reels from the store';
      $('#dialog-disclaimer').textContent = 'Ask us about sizing, included pieces and current availability.';
      document.querySelector('meta[name="description"]').content = `Explore ${storeName}’s collection and enquire directly with the store.`;
      $('#store-contact').replaceChildren(contactContent());
      $('#store-contact').hidden = false;
    } else if (isPreview) {
      const sourceOnly = products.length > 0 && products.every(product => product.design?.category === 'Instagram source');
      document.body.classList.add('prospect-preview');
      if (!products.length) $('#hero-title').textContent = 'The collection is on its way.';
      if (sourceOnly) $('#hero-title').replaceChildren(document.createTextNode(storeName), node('br'), node('em', '', 'In photographs & films.'));
      $('#hero-image-label').textContent = 'ORIGINAL SOURCE IMAGERY';
      $('#hero-product-count + span').textContent = 'Source photos and Reel references';
      $('.hero-link').textContent = 'Explore the collection';
      $('#dialog-disclaimer').textContent = 'These are visual observations from source imagery. Price, sizes, fabric, work, availability and included pieces have not been confirmed by the seller.';
      if (!products.length) {
        document.body.classList.add('preview-pending');
        $('#hero-image').parentElement.hidden = true;
        const refresh = node('button', 'button button-outline', 'Refresh preview');
        refresh.type = 'button';
        refresh.addEventListener('click', () => location.reload());
        $('.hero-copy').append(refresh);
        $('#hero-product-count').textContent = 'No products ready to show';
      }
    }
    const sourceOnly = isPreview && products.length > 0 && products.every(product => product.design?.category === 'Instagram source');
    if (!isPreview || products.length) $('#hero-product-count').textContent = `${products.length} ${sourceOnly ? 'source posts' : products.length === 1 ? 'look' : 'looks'} · ${products.reduce((count, product) => count + reelsFor(product).length, 0)} reel references`;
    const heroProduct = products.find(product => photosFor(product).length);
    if (heroProduct) {
      const hero = $('#hero-image');
      hero.src = photoSource(photosFor(heroProduct)[0]);
      hero.alt = text(heroProduct.title) || 'Outfit from the sample collection';
      hero.hidden = false;
      const heroButton = node('button', 'hero-product-target');
      heroButton.type = 'button';
      heroButton.setAttribute('aria-label', `View ${heroProduct.title}`);
      heroButton.addEventListener('click', () => openProduct(heroProduct, heroButton));
      hero.parentElement.append(heroButton);
    }
    const colours = [...new Set(products.map(product => text(product.design?.colour)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    colourFilter.append(...colours.map(colour => {
      const option = node('option', '', colour);
      option.value = colour;
      return option;
    }));
    if (isStore) metrics = createMetricsTracker({shopSlug});
    renderProducts();
    if (location.hash) openLinkedProduct();
  } catch {
    if (isStore || requestedPreview) {
      $('#hero-title').textContent = requestedPreview ? 'Preview unavailable' : 'Store unavailable';
      $('#hero-description').textContent = requestedPreview ? 'This preview link may be invalid, expired or no longer available.' : 'This store may not be published yet, or the link may have changed.';
      $('#load-error p').textContent = 'Check the store link or refresh the page to try again.';
    }
    $('#load-error').hidden = false;
    $('#result-count').textContent = 'Collection unavailable';
    search.disabled = true;
    colourFilter.disabled = true;
    videoFilter.disabled = true;
  } finally {
    grid.setAttribute('aria-busy', 'false');
  }
}

init();
