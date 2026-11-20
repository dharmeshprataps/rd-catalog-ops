let activeController = null;
let currentShop = '';
let selectedDays = 7;
let requestVersion = 0;
const $ = selector => document.querySelector(selector);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const percent = value => typeof value === 'number' && Number.isFinite(value) ? `${Math.max(0, Math.min(100, value)).toFixed(1)}%` : '—';
function el(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = String(value);
  return element;
}
function buildShell() {
  const root = $('#insights-screen');
  if (!root || root.dataset.ready) return root;
  root.dataset.ready = 'true';
  const heading = el('div', 'section-heading');
  heading.append(el('p', 'eyebrow', 'YOUR COLLECTION, UNDERSTOOD'), el('h1', '', 'Shop insights.'), el('p', '', 'See what attracts attention, what prompts contact, and what needs a little care.'));
  const tools = el('div', 'insights-tools');
  const label = el('label', '', 'Time period');
  const select = el('select'); select.id = 'insights-days';
  for (const days of [7, 30]) { const option = el('option', '', `Past ${days} days`); option.value = String(days); select.append(option); }
  select.value = String(selectedDays); label.append(select);
  select.addEventListener('change', () => { selectedDays = Number(select.value); void loadInsights(); });
  const refresh = el('button', 'button secondary', 'Refresh'); refresh.type = 'button'; refresh.id = 'insights-refresh'; refresh.addEventListener('click', loadInsights);
  tools.append(label, refresh);
  const status = el('p', 'helper'); status.id = 'insights-status'; status.setAttribute('role', 'status');
  const error = el('p', 'form-error'); error.id = 'insights-error'; error.hidden = true; error.setAttribute('role', 'alert');
  const content = el('div'); content.id = 'insights-content';
  const note = el('p', 'helper insights-explanation', 'Visits are approximate anonymous browsing sessions. WhatsApp taps show an attempt to open a chat; they do not confirm a message, enquiry or sale. Signed-in seller previews and the sample catalogue are excluded. Audience data starts when tracking is enabled.');
  root.append(heading, tools, status, error, content, note);
  return root;
}
function card(label, value, detail) {
  const node = el('article', 'panel insight-card'); node.append(el('p', 'eyebrow', label), el('strong', 'insight-number', value)); if (detail) node.append(el('p', 'helper', detail)); return node;
}
function section(title, description) {
  const node = el('section', 'panel insights-panel'); node.append(el('h2', '', title)); if (description) node.append(el('p', 'helper', description)); return node;
}
function render(data) {
  if (!data || typeof data !== 'object' || !data.summary || !Array.isArray(data.products) || !Array.isArray(data.daily) || !Array.isArray(data.sources) || !data.health) throw new Error('Insights could not be read. Please refresh.');
  const content = $('#insights-content'); const summary = data.summary;
  const cards = el('div', 'insight-cards');
  cards.append(card('Shop visits', count(summary.visits), 'Anonymous browsing sessions'), card('Viewed products', count(summary.productViewSessions), 'Sessions that opened a product'), card('WhatsApp intent', count(summary.whatsappSessions), 'Sessions that tapped WhatsApp'), card('Contact intent rate', percent(summary.enquiryIntentRate), 'Visits with a WhatsApp tap'), card('Drafts to review', count(data.health.drafts), 'Private products awaiting your review'));
  const nodes = [cards];
  if (!count(summary.visits)) { const empty = section('Your first insights are on the way.', 'Publish your products and share your shop link. Visitor activity will appear here as people browse. The catalogue tasks below are available now.'); nodes.push(empty); }
  const trend = section('Visits over time', 'Daily visits in the selected period. Counts are recorded in UTC.');
  const chart = el('ol', 'insights-trend');
  const days = data.daily.slice(0, 30), maximum = Math.max(1, ...days.map(day => count(day.visits)));
  for (const day of days) {
    const row = el('li'); const date = el('span', '', typeof day.day === 'string' ? day.day.slice(5, 10) : '');
    const track = el('span', 'insight-bar-track'); const bar = el('span', 'insight-bar'); bar.style.width = `${count(day.visits) / maximum * 100}%`; bar.setAttribute('aria-hidden', 'true'); track.append(bar);
    row.append(date, track, el('span', '', count(day.visits))); chart.append(row);
  }
  trend.append(chart); nodes.push(trend);
  const products = section('Products that prompt interest', 'Compare visibility, product opens and WhatsApp taps. Product intent rate is the share of product-viewing sessions that also tapped WhatsApp for that product. Small samples are shown as counts.');
  const tableWrap = el('div', 'insights-table-wrap'); const table = el('table', 'insights-table');
  table.append(el('caption', 'visually-hidden', 'Product views and WhatsApp contact intent'));
  const head = el('thead'); const hr = el('tr'); for (const title of ['Product', 'Seen', 'Opened', 'WhatsApp taps', 'Intent rate', 'Reel plays']) { const th = el('th', '', title); th.scope = 'col'; hr.append(th); } head.append(hr); table.append(head);
  const body = el('tbody');
  for (const product of data.products.slice(0, 20)) {
    const row = el('tr'); const title = el('th', '', String(product.title || 'Untitled product').slice(0, 160)); title.scope = 'row'; row.append(title);
    for (const value of [count(product.impressions), count(product.opens), count(product.whatsappTaps), percent(product.enquiryIntentRate), count(product.reelPlays)]) row.append(el('td', '', value));
    body.append(row);
  }
  table.append(body); tableWrap.append(table); products.append(tableWrap);
  if (!data.products.length) products.append(el('p', 'helper', 'Product activity will appear after visitors explore your published collection.'));
  nodes.push(products);
  const sources = section('Where visits come from', 'Channel labels use tracked links or the referring website. Missing source information is grouped as direct or unknown.');
  const sourceList = el('ul', 'insights-source-list'); const labels = {instagram:'Instagram',whatsapp:'WhatsApp',direct:'Direct / unknown',other:'Other links'};
  for (const source of data.sources.slice(0, 4)) sourceList.append(el('li', '', `${labels[source.source] || 'Other links'}: ${count(source.visits)} visits · ${count(source.whatsappSessions)} sessions tapped WhatsApp`));
  if (!data.sources.length) sourceList.append(el('li', '', 'No visitor sources recorded yet.'));
  sources.append(sourceList); nodes.push(sources);
  const health = section('A little care for your collection', 'These tasks use your current catalogue, independent of visitor tracking.'); const tasks = el('ul', 'insights-task-list');
  const h = data.health;
  for (const line of [`${count(h.published)} published products · ${count(h.drafts)} private drafts`, `${count(h.missingCover)} products need a cover photo`, `${count(h.missingDetails)} products need selling details confirmed`]) tasks.append(el('li', '', line));
  if (h.missingWhatsapp) tasks.append(el('li', '', 'Add your WhatsApp number in My shop before publishing.'));
  if (h.import && typeof h.import === 'object') {
    const imports = h.import;
    tasks.append(el('li', '', `${count(imports.completed)} completed imports · ${count(imports.failed)} stopped imports in this period`));
    if (count(imports.mediaWarnings)) tasks.append(el('li', '', `${count(imports.mediaWarnings)} imports have media to review.`));
  }
  health.append(tasks); nodes.push(health); content.replaceChildren(...nodes);
}
async function loadInsights() {
  const root = buildShell(); if (!root || root.hidden || !currentShop) return;
  activeController?.abort(); const controller = new AbortController(); activeController = controller; const version = ++requestVersion;
  $('#insights-status').textContent = 'Loading your shop insights…'; $('#insights-error').hidden = true; $('#insights-refresh').disabled = true;
  try {
    const response = await fetch(`/api/platform/insights?days=${selectedDays}`, {credentials:'same-origin',cache:'no-store',signal:controller.signal,headers:{'X-Catalog-Shop':currentShop}});
    const data = await response.json();
    if (controller.signal.aborted || version !== requestVersion || root.hidden) return;
    if (response.status === 401) { document.dispatchEvent(new Event('seller-auth-expired')); return; }
    if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Insights are temporarily unavailable.');
    render(data); $('#insights-status').textContent = `Past ${selectedDays} days · refresh to see the latest activity`;
  } catch (error) {
    if (controller.signal.aborted || version !== requestVersion) return;
    $('#insights-content').replaceChildren(); $('#insights-status').textContent = '';
    $('#insights-error').textContent = error.message; $('#insights-error').hidden = false;
  } finally { if (version === requestVersion) $('#insights-refresh').disabled = false; }
}
export function closeSellerInsights() { requestVersion += 1; activeController?.abort(); activeController = null; currentShop = ''; $('#insights-content')?.replaceChildren(); }
export function openSellerInsights({shopSlug} = {}) { currentShop = typeof shopSlug === 'string' ? shopSlug : ''; buildShell(); void loadInsights(); }
