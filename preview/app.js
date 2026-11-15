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

function photosFor(product) {
  return (Array.isArray(product.photos) ? product.photos : []).filter(photo => mediaPath(photo?.filename));
}

function reelsFor(product) {
  return (Array.isArray(product.reels) ? product.reels : []).filter(reel => mediaPath(reel?.filename) || sourceUrl(reel?.url));
}

function sourceUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ['instagram.com', 'www.instagram.com'].includes(url.hostname) && !url.username && !url.password && !url.port && /^\/(reel|p|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) ? url.href : '';
  } catch { return ''; }
}

function priceFor(product) {
  const price = text(product.price);
  return price ? `${price} · confirm with seller` : 'Price on enquiry';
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
    image.src = mediaPath(photos[0].filename);
    image.alt = text(product.title) || 'Outfit from the sample collection';
    image.loading = index < 2 ? 'eager' : 'lazy';
    image.decoding = 'async';
    cover.append(image);
  } else {
    cover.append(node('span', 'cover-placeholder', 'Explore this look'));
  }
  cover.append(node('span', 'image-badge', `LOOK ${String(index + 1).padStart(2, '0')}`));
  if (reels.length) cover.append(node('span', 'video-badge', `▶ ${reels.length} ${reels.length === 1 ? 'reel' : 'reels'}`));
  const body = node('div', 'product-body');
  body.append(node('p', 'eyebrow', [text(design.colour), text(design.category)].filter(Boolean).join(' / ') || 'THE COLLECTION'));
  body.append(node('h3', '', text(product.title) || 'Untitled look'));
  const description = [text(design.silhouette), text(design.embroidery)].filter(Boolean).join('. ');
  if (description) body.append(node('p', 'product-note', description));
  const foot = node('div', 'product-foot');
  foot.append(node('span', 'price', priceFor(product)));
  const details = node('button', 'text-button', 'Explore the look ↗');
  details.type = 'button';
  details.setAttribute('aria-label', `Explore ${text(product.title) || 'this look'}`);
  foot.append(details);
  body.append(foot);
  article.append(cover, body);
  cover.addEventListener('click', () => openProduct(product, cover));
  details.addEventListener('click', () => openProduct(product, details));
  return article;
}

function renderProducts() {
  const query = search.value.trim().toLocaleLowerCase();
  const selectedColour = colourFilter.value;
  const filtered = products.filter(product => {
    const searchable = [product.title, ...Object.values(product.design || {})].map(text).join(' ').toLocaleLowerCase();
    return (!query || searchable.includes(query)) && (!selectedColour || text(product.design?.colour) === selectedColour) && (!videoFilter.checked || reelsFor(product).length > 0);
  });
  grid.replaceChildren(...filtered.map(product => card(product, products.indexOf(product))));
  $('#empty-state').hidden = filtered.length !== 0;
  $('#result-count').textContent = `${filtered.length} of ${products.length} ${products.length === 1 ? 'look' : 'looks'}${query || selectedColour || videoFilter.checked ? ' shown' : ' to explore'}`;
}

async function reelBlob(source, signal) {
  const url = new URL(source, location.href);
  if (url.origin !== location.origin || !/\.mp4$/i.test(url.pathname)) throw new Error('Invalid reel source');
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
    releaseSource();
    const localSource = mediaPath(reels[index].filename);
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
  section.append(title, node('p', 'section-intro', 'Source imagery from the seller’s collection.'));
  if (!photos.length) {
    section.append(node('p', 'section-intro', 'No still photos are included for this look. See the reels above.'));
    return section;
  }
  const image = node('img', 'source-photo');
  image.src = mediaPath(photos[0].filename);
  image.alt = `${text(product.title)} — source photo 1 of ${photos.length}`;
  image.decoding = 'async';
  const thumbnails = node('div', 'photo-thumbnails');
  thumbnails.setAttribute('role', 'group');
  thumbnails.setAttribute('aria-label', 'Choose a source photo');
  const count = node('p', 'photo-count', `Photo 1 of ${photos.length}`);
  count.setAttribute('role', 'status');
  const buttons = photos.map((photo, index) => {
    const button = node('button');
    button.type = 'button';
    button.setAttribute('aria-label', `Show source photo ${index + 1} of ${photos.length}`);
    button.setAttribute('aria-pressed', String(index === 0));
    const thumb = node('img');
    thumb.src = mediaPath(photo.filename);
    thumb.alt = '';
    thumb.loading = 'lazy';
    button.append(thumb);
    button.addEventListener('click', () => {
      image.src = mediaPath(photo.filename);
      image.alt = `${text(product.title)} — source photo ${index + 1} of ${photos.length}`;
      count.textContent = `Photo ${index + 1} of ${photos.length}`;
      buttons.forEach((item, buttonIndex) => item.setAttribute('aria-pressed', String(buttonIndex === index)));
    });
    return button;
  });
  thumbnails.append(...buttons);
  section.append(image, thumbnails, count);
  return section;
}

function observations(product) {
  const section = node('section', 'observations');
  const heading = node('h3', 'section-title', 'A closer look');
  heading.id = 'observations-heading';
  section.setAttribute('aria-labelledby', heading.id);
  section.append(heading, node('p', 'section-intro', 'AI observations from the imagery, for exploration. Garment details need seller confirmation.'));
  const design = product.design || {};
  const facts = node('dl', 'detail-facts');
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

function openProduct(product, trigger) {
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
  content.replaceChildren(...children);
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

async function init() {
  try {
    const response = await fetch('./catalogue.json', { method: 'GET', credentials: 'omit' });
    if (!response.ok) throw new Error('Catalogue unavailable');
    const catalogue = await response.json();
    if (!Array.isArray(catalogue.products)) throw new Error('Invalid catalogue');
    products = catalogue.products;
    const seller = catalogue.seller || {};
    const sellerName = text(seller.name);
    const handle = text(seller.handle);
    $('#seller-handle').textContent = handle ? (handle.startsWith('@') ? handle : `@${handle}`) : sellerName || 'THE COLLECTION';
    if (sellerName) document.title = `${sellerName} — Collection preview · rd.ai studio`;
    if (text(catalogue.notice)) $('#catalogue-notice').textContent = `${text(catalogue.notice)} Prices, availability and garment details need seller confirmation. AI observations may be incomplete or inaccurate.`;
    $('#hero-product-count').textContent = `${products.length} ${products.length === 1 ? 'look' : 'looks'} · ${products.reduce((count, product) => count + reelsFor(product).length, 0)} reel references`;
    const heroProduct = products.find(product => photosFor(product).length);
    if (heroProduct) {
      const hero = $('#hero-image');
      hero.src = mediaPath(photosFor(heroProduct)[0].filename);
      hero.alt = text(heroProduct.title) || 'Outfit from the sample collection';
      hero.hidden = false;
    }
    const colours = [...new Set(products.map(product => text(product.design?.colour)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    colourFilter.append(...colours.map(colour => {
      const option = node('option', '', colour);
      option.value = colour;
      return option;
    }));
    renderProducts();
  } catch {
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
