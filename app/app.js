const state = {
  batches: [], activeBatch: null, view: "studio", collectionTab: "products", filter: "all", query: "",
  jobs: [], capabilities: null, tryon: null, pipelineError: "", jobTimer: null, polling: false, batchLoad: 0,
  dialog: null, dialogTrigger: null, tryonTimer: null, upload: null, tryonJob: null, requestId: null,
};
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value = "") => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
const text = (value) => Array.isArray(value) ? value.map(text).filter(Boolean).join(" · ") : value && typeof value === "object" ? text(value.description || value.summary || value.value || "") : String(value ?? "");
const items = () => state.activeBatch?.items || state.activeBatch?.products || [];
const media = (item) => item.media || [];
const photos = (item) => media(item).filter((entry) => entry.filename && ["source-photo", "model-image", "generated-image", "product-image"].includes(entry.kind));
const reels = (item) => media(item).filter((entry) => ["instagram-reel", "video", "source-video"].includes(entry.kind));
const mediaUrl = (filename, batchId = state.activeBatch?.id) => `/media/${encodeURIComponent(batchId)}/${encodeURIComponent(filename)}`;
const photo = (item) => photos(item)[0] ? mediaUrl(photos(item)[0].filename) : "";
const fact = (item, key) => text(item.facts?.[key]?.value);
const isConfirmed = (item) => item.state === "approved-for-publish";
const design = (item) => item.design || item.analysis?.design || {};
const observed = (item) => text(design(item).description || item.analysis?.summary || fact(item, "colour") || design(item).colour || fact(item, "visibleDesign"));
const sourceIds = (item) => item.source?.sourcePostIds || item.sourcePostIds || item.sources || [];
const sourceCount = (item) => Math.max(1, sourceIds(item).length || item.grouping?.sourceCount || 0);
const done = (job) => ["complete", "completed", "succeeded", "success", "failed", "error", "cancelled", "interrupted", "submission-unknown", "timed-out", "deleted", "expired"].includes(job.status);
const successful = (job) => ["complete", "completed", "succeeded", "success"].includes(job.status);
const tryonReferences = new Map();
const tryonReferenceKey = (batchId, slug) => `rdai.tryon.${encodeURIComponent(batchId)}.${encodeURIComponent(slug)}`;
function getTryonReference(batchId, slug) {
  const key = tryonReferenceKey(batchId, slug);
  if (tryonReferences.has(key)) return tryonReferences.get(key);
  try {
    const reference = JSON.parse(sessionStorage.getItem(key));
    if (reference && typeof reference.requestId === "string") { tryonReferences.set(key, reference); return reference; }
  } catch { /* Session storage can be unavailable; in-memory references still work. */ }
  return null;
}
function saveTryonReference(batchId, slug, reference) {
  const key = tryonReferenceKey(batchId, slug);
  if (reference) tryonReferences.set(key, reference); else tryonReferences.delete(key);
  try { if (reference) sessionStorage.setItem(key, JSON.stringify(reference)); else sessionStorage.removeItem(key); } catch { /* No photo data is ever stored here. */ }
}
function rememberTryonJob(job, overlay) {
  const previous = getTryonReference(overlay.dataset.batchId, overlay.dataset.itemSlug);
  if (previous) saveTryonReference(overlay.dataset.batchId, overlay.dataset.itemSlug, { ...previous, jobId: job.id, status: job.status });
}

async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { "content-type": "application/json", ...options.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(text(data.error?.message || data.error || data.message) || `Request failed (${response.status}).`);
  return data;
}

function message(value = "") { $("#global-message").textContent = value; $("#global-message").hidden = !value; }
function empty(title, description, symbol = "◇") { return `<div class="empty-state"><span aria-hidden="true">${symbol}</span><h3>${esc(title)}</h3><p>${esc(description)}</p></div>`; }
function updateUrl() {
  const url = new URL(location.href);
  url.searchParams.set("view", state.view);
  if (state.activeBatch) url.searchParams.set("batch", state.activeBatch.id);
  history.replaceState(null, "", url);
}
function setView(view) {
  state.view = view === "catalogue" ? "catalogue" : "studio";
  $("#studio-view").hidden = state.view !== "studio";
  $("#catalogue-view").hidden = state.view !== "catalogue";
  $("#breadcrumb").textContent = `Workspace / ${state.view === "studio" ? "Catalogue studio" : "Shopper preview"}`;
  $$("[data-view]").forEach((button) => { const active = button.dataset.view === state.view; button.classList.toggle("active", active); if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current"); });
  updateUrl();
}
function renderBatches() {
  $("#batch-list").innerHTML = state.batches.length ? state.batches.map((batch) => `<button class="batch ${batch.id === state.activeBatch?.id ? "active" : ""}" data-batch="${esc(batch.id)}"><strong>${esc(batch.seller?.name || batch.collection?.name || batch.id)}</strong><small>${esc(batch.itemCount ?? batch.productCount ?? 0)} products · ${esc(batch.collection?.name?.includes("draft") ? "Private draft" : (batch.status || "In review").replaceAll("-", " "))}</small></button>`).join("") : '<p class="muted small">Your imported collections will appear here.</p>';
  $$("[data-batch]").forEach((button) => button.addEventListener("click", () => loadBatch(button.dataset.batch).catch((error) => message(error.message))));
}
function excludedPosts() {
  const batch = state.activeBatch;
  if (!batch) return [];
  const excluded = batch.excludedPosts || batch.excluded || batch.analysis?.excludedPosts || batch.analysis?.excluded;
  if (Array.isArray(excluded)) return excluded;
  return (batch.analysis?.observations || []).filter((post) => post.include === false || post.excluded === true || ["exclude", "excluded", "rejected"].includes(post.decision));
}
function totalSources() {
  const batch = state.activeBatch;
  if (!batch) return 0;
  return batch.sourcePostCount || batch.postCount || batch.posts?.length || batch.sourcePosts?.length || batch.analysis?.observations?.length || items().reduce((total, item) => total + sourceCount(item), 0) + excludedPosts().length;
}
function renderStats() {
  const all = items();
  $("#stats").innerHTML = [[totalSources(), "source posts in this collection"], [all.length, "individual product groups"], [all.filter((item) => reels(item).length).length, "products with source Reels"], [all.filter(isConfirmed).length, "products reviewed & approved"]].map(([value, label]) => `<div class="stat"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`).join("");
}
function renderOperator() {
  const batch = state.activeBatch;
  const all = items();
  $("#collection-title").textContent = batch?.seller?.name ? `${batch.seller.name} / The collection` : "Your next collection starts here";
  $("#collection-description").textContent = batch ? (batch.analysis?.completedAt ? "Products grouped from the source content. Review their design details and seller facts before sharing." : "Original seller imagery and source Reels, ready for detailed analysis and product review.") : "Add a profile above to bring its latest posts into your workspace.";
  $("#product-count").textContent = all.length;
  $("#excluded-count").textContent = excludedPosts().length;
  $("#grouping-summary").textContent = batch ? `${totalSources()} source posts · ${all.length} products` : "";
  $("#products-tab").classList.toggle("selected", state.collectionTab === "products");
  $("#excluded-tab").classList.toggle("selected", state.collectionTab === "excluded");
  $("#products-tab").setAttribute("aria-selected", String(state.collectionTab === "products"));
  $("#excluded-tab").setAttribute("aria-selected", String(state.collectionTab === "excluded"));
  if (state.collectionTab === "excluded") {
    const excluded = excludedPosts();
    $("#review-content").innerHTML = excluded.length ? `<div class="excluded-list">${excluded.map((entry) => {
      const source = batch.sourcePosts?.find((post) => post.id === entry.sourcePostId);
      const url = instagramUrl(entry.url || entry.sourceUrl || entry.permalink || source?.url || "");
      const filename = entry.filename || entry.media?.find?.((file) => file.kind === "source-photo")?.filename || source?.images?.[0]?.filename;
      return `<article class="excluded-row">${filename ? `<img src="${esc(mediaUrl(filename))}" alt="Excluded source frame" loading="lazy">` : ""}<div><h3>${esc(entry.title || entry.postId || entry.sourcePostId || entry.id || "Source post")}</h3><p>${esc(text(entry.reason || entry.exclusionReason || entry.summary || "Filtered out during garment analysis."))}</p></div>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">View source ↗</a>` : ""}</article>`;
    }).join("")}</div>` : empty("A deliberate edit.", "After analysis, non-product posts, unusable frames and excluded content appear here with their reasons.");
  } else {
    $("#review-content").innerHTML = all.length ? `<div class="operator-grid">${all.map((item) => productCard(item, false)).join("")}</div>` : empty("The collection is waiting.", "Import the profile, then run analysis to turn its posts into distinct product groups.");
  }
  bindProductButtons($("#review-content"));
  renderCapabilities();
}
function productCard(item, shopper) {
  const src = photo(item);
  const count = sourceCount(item);
  const videoCount = reels(item).length;
  const slug = item.slug || item.id;
  const garmentCategory = text(design(item).category || fact(item, "category") || "Occasionwear");
  return `<article class="product-card ${shopper ? "shop-card" : ""}"><div class="product-cover"><button class="cover-button" data-open="${esc(slug)}" aria-label="Explore ${esc(item.title)}">${src ? `<img src="${esc(src)}" alt="${esc(item.title)}" loading="lazy">` : '<span class="muted small">Image not available</span>'}</button><span class="image-badge">${shopper ? esc(garmentCategory.toUpperCase()) : `${count} SOURCE ${count === 1 ? "POST" : "POSTS"}`}</span>${videoCount ? `<span class="video-badge">▷ ${videoCount > 1 ? `${videoCount} Reels` : "Watch the Reel"}</span>` : ""}</div><div class="product-body"><p class="eyebrow">${shopper ? esc(state.activeBatch?.seller?.name || "THE COLLECTION") : isConfirmed(item) ? "SELLER APPROVED" : item.grouping ? "GROUPED PRODUCT · REVIEW" : "PRODUCT REVIEW"}</p><h3>${esc(item.title)}</h3>${!shopper ? `<p class="product-note">${esc(observed(item) || "Review the source imagery and add seller-confirmed product details.")}</p>` : ""}<div class="product-foot"><span>${shopper ? esc(fact(item, "price") || "Enquire for price") : `${Object.entries(item.facts || {}).filter(([key, value]) => ["price", "size", "fabric", "work", "availability"].includes(key) && value?.status === "seller-confirmed").length}/5 seller details confirmed`}</span><button class="text-button" ${shopper ? `data-open="${esc(slug)}" data-detail-tab="tryon"` : `data-review="${esc(slug)}"`}>${shopper ? "Try it on ↗" : "Review product →"}</button></div></div></article>`;
}
function bindProductButtons(root) {
  $$("[data-open]", root).forEach((button) => button.addEventListener("click", () => openProduct(button.dataset.open, button.dataset.detailTab || "reels")));
  $$("[data-review]", root).forEach((button) => button.addEventListener("click", () => openReview(button.dataset.review)));
}
function colourGroup(item) {
  const value = `${text(design(item).colour)} ${fact(item, "colour")} ${item.title}`.toLowerCase();
  for (const [colour, pattern] of [["Red", /red|crimson|ruby|maroon|burgundy/], ["Pink", /pink|blush|rose/], ["Blue", /blue|navy|teal/], ["Green", /green|emerald|mint/], ["Ivory", /ivory|white|cream|champagne/], ["Yellow & gold", /yellow|gold|mustard/], ["Purple", /purple|lavender|lilac/], ["Orange", /orange|rust|peach/], ["Black", /black|charcoal/]]) if (pattern.test(value)) return colour;
  return "Other colours";
}
function renderShop() {
  const all = items();
  $("#store-name").textContent = state.activeBatch?.seller?.name || "The Collection";
  $("#store-product-count").textContent = `${all.length} looks`;
  const src = all[0] && photo(all[0]);
  $("#hero-image").hidden = !src;
  if (src) $("#hero-image").src = src;
  const colours = [...new Set(all.map(colourGroup))];
  const filters = [["all", `All looks (${all.length})`], ...(all.some((item) => reels(item).length) ? [["reels", "With video"]] : []), ...colours.map((colour) => [colour, colour])];
  $("#shop-filters").innerHTML = filters.map(([value, label]) => `<button class="filter-chip ${state.filter === value ? "selected" : ""}" data-filter="${esc(value)}" aria-pressed="${state.filter === value}">${esc(label)}</button>`).join("");
  $$("[data-filter]").forEach((button) => button.addEventListener("click", () => { state.filter = button.dataset.filter; renderShop(); }));
  const visible = all.filter((item) => (state.filter === "all" || (state.filter === "reels" ? reels(item).length : colourGroup(item) === state.filter)) && `${item.title} ${observed(item)} ${Object.values(design(item)).map(text).join(" ")}`.toLowerCase().includes(state.query.toLowerCase()));
  $("#shop-grid").innerHTML = visible.length ? visible.map((item) => productCard(item, true)).join("") : empty(all.length ? "Find your next favourite." : "A new edit is on its way.", all.length ? "Try another colour or search term to explore more of the collection." : "Select an imported collection to explore its outfits, matching Reels and virtual try-on.");
  bindProductButtons($("#shop-grid"));
}
function capabilityReady(value) { return value === true || value?.enabled === true || value?.ready === true || value?.available === true || value?.authenticated === true; }
function renderCapabilities() {
  const caps = state.capabilities || {};
  const instagramReady = capabilityReady(caps.instagram);
  const analysisCapability = caps.analysis || caps.codex;
  const analysisReady = capabilityReady(analysisCapability) && analysisCapability?.authenticated !== false;
  const tryonCapability = state.tryon || caps.tryon;
  const tryonReady = tryonCapability?.provider === "chatgpt" && capabilityReady(tryonCapability);
  for (const [id, ready, label] of [["instagram", instagramReady, "Ready"], ["analysis", analysisReady, "ChatGPT account"], ["tryon", tryonReady, "ChatGPT account"]]) {
    const node = $(`#${id}-capability`); node.classList.toggle("ready", ready); node.textContent = ready ? label : state.capabilities === null && !state.pipelineError ? "Checking…" : "Setup needed";
  }
  const pending = state.jobs.some((job) => !done(job));
  $("#import-button").disabled = pending || !instagramReady || !analysisReady;
  $("#import-only-button").disabled = pending || !instagramReady;
  $("#analyze-button").disabled = !state.activeBatch || pending || !analysisReady;
  $("#pipeline-note").textContent = state.pipelineError || (!analysisReady ? text(analysisCapability?.reason || analysisCapability?.message || "Connect your ChatGPT account in the local Codex CLI to enable image analysis and grouping.") : !instagramReady ? text(caps.instagram?.reason || caps.instagram?.message || "The local Instagram importer needs an authenticated Instagram session.") : "Image analysis and preview generation use your signed-in ChatGPT account. Account usage limits apply.");
}
function renderJobs() {
  $("#jobs").innerHTML = state.jobs.slice(0, 4).map((job) => {
    const complete = done(job);
    const failed = complete && !successful(job);
    const progress = typeof job.progress === "object" ? job.progress : null;
    const detail = text(job.message || progress?.message || progress?.phase || job.phase || job.stage || (complete ? "" : "Working in the local workspace…"));
    const numericProgress = Number(progress?.percent ?? (typeof job.progress === "number" ? job.progress : NaN));
    return `<div class="job"><div class="job-head"><strong>${complete ? "" : '<span class="spinner" aria-hidden="true"></span>'}${esc(job.label || job.type?.replaceAll("-", " ") || "Catalogue pipeline")}</strong><span class="status-pill ${successful(job) ? "approved" : ""}">${esc((job.status || "queued").replaceAll("-", " "))}</span></div>${detail ? `<p>${esc(detail)}</p>` : ""}${failed ? `<p class="error-text">${esc(text(job.error?.message || job.error || "This job did not finish. Check the connection and try again."))}</p>` : ""}${!complete ? `<div class="job-progress ${Number.isFinite(numericProgress) ? "" : "running"}"><span ${Number.isFinite(numericProgress) ? `style="width:${Math.max(0, Math.min(100, numericProgress))}%"` : ""}></span></div>` : ""}</div>`;
  }).join("");
  renderCapabilities();
}
async function loadBatch(id) {
  const sequence = ++state.batchLoad;
  const batch = await api(`/api/batches/${encodeURIComponent(id)}`);
  if (sequence !== state.batchLoad) return;
  state.activeBatch = batch;
  state.filter = "all";
  renderBatches(); renderStats(); renderOperator(); renderShop(); updateUrl();
}
async function refreshBatches(preferredId) {
  const result = await api("/api/batches");
  state.batches = Array.isArray(result) ? result : result.batches || [];
  renderBatches();
  const id = preferredId || state.activeBatch?.id || state.batches.find((batch) => (batch.itemCount ?? batch.productCount ?? 0) > 0)?.id || state.batches[0]?.id;
  if (id && state.batches.some((batch) => batch.id === id)) await loadBatch(id);
  else { renderStats(); renderOperator(); renderShop(); }
}
function rememberJob(value) {
  const job = value.job || value;
  if (!job.id) throw new Error("The server did not return a trackable job.");
  state.jobs = [job, ...state.jobs.filter((entry) => entry.id !== job.id)];
  renderJobs(); scheduleJobs(); return job;
}
function scheduleJobs() {
  clearTimeout(state.jobTimer);
  if (state.jobs.some((job) => !done(job))) state.jobTimer = setTimeout(pollJobs, 2500);
}
async function pollJobs() {
  if (state.polling) return;
  state.polling = true;
  try {
    const pending = state.jobs.filter((job) => !done(job));
    const results = await Promise.allSettled(pending.map((job) => api(`/api/jobs/${encodeURIComponent(job.id)}`)));
    let completedBatch;
    for (let index = 0; index < results.length; index++) {
      const result = results[index];
      if (result.status === "rejected") { message(`Unable to refresh pipeline status: ${result.reason.message}`); continue; }
      const next = result.value.job || result.value;
      state.jobs = state.jobs.map((job) => job.id === next.id ? next : job);
      if (successful(next)) completedBatch = next.batchId || next.result?.batchId || completedBatch;
      if (successful(next) && next.result?.analysisJobId && !state.jobs.some((job) => job.id === next.result.analysisJobId)) {
        const child = await api(`/api/jobs/${encodeURIComponent(next.result.analysisJobId)}`);
        state.jobs.unshift(child.job || child);
      }
    }
    renderJobs();
    if (completedBatch) await refreshBatches(completedBatch);
  } catch (error) { message(error.message); }
  finally { state.polling = false; scheduleJobs(); }
}
async function startPipeline(importOnly = false) {
  const form = $("#import-form");
  if (!form.reportValidity()) return;
  message();
  $("#import-button").disabled = true;
  $("#import-only-button").disabled = true;
  try {
    const data = new FormData(form);
    rememberJob(await api(importOnly ? "/api/pipeline/import" : "/api/pipeline/run", { method: "POST", body: JSON.stringify({ profileUrl: data.get("profileUrl"), limit: Number(data.get("limit")) }) }));
  } catch (error) { message(error.message); renderCapabilities(); }
}
function instagramUrl(value) {
  try { const url = new URL(value); const match = url.pathname.match(/^\/(reel|p|tv)\/([A-Za-z0-9_-]+)\/?$/); return url.protocol === "https:" && ["instagram.com", "www.instagram.com"].includes(url.hostname) && match ? `https://www.instagram.com/${match[1]}/${match[2]}/` : ""; } catch { return ""; }
}
function closeDialog() {
  clearTimeout(state.tryonTimer);
  $("#dialog-root").replaceChildren();
  document.body.style.overflow = "";
  state.dialog = null; state.upload = null; state.tryonJob = null; state.requestId = null;
  state.dialogTrigger?.focus();
}
function createDialog(title, content) {
  if (state.dialog) closeDialog();
  state.dialogTrigger = document.activeElement;
  const overlay = document.createElement("div"); overlay.className = "modal-overlay";
  overlay.innerHTML = `<section class="product-dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><button class="dialog-close" aria-label="Close product">×</button><header class="dialog-header"><p class="eyebrow">${esc(state.activeBatch?.seller?.name || "THE COLLECTION")}</p><h2 id="dialog-title">${esc(title)}</h2></header>${content}</section>`;
  $("#dialog-root").append(overlay);
  document.body.style.overflow = "hidden";
  state.dialog = overlay;
  $(".dialog-close", overlay).addEventListener("click", closeDialog);
  overlay.addEventListener("click", (event) => { if (event.target === overlay) closeDialog(); });
  $(".dialog-close", overlay).focus();
  return overlay;
}
function detailFacts(item) {
  const d = design(item);
  const fields = [["Colour", fact(item, "colour") || text(d.colour)], ["Silhouette", text(d.silhouette) || fact(item, "silhouette")], ["Neckline", text(d.neckline)], ["Sleeves", text(d.sleeves)], ["Embroidery & surface", text(d.embroidery)], ["Motif placement", text(d.motifPlacement)], ["Border & hem", text(d.hem)], ["Drapes / dupattas", text(d.dupattas)], ["Price", fact(item, "price") || "Enquire with the seller"], ["Sizes", fact(item, "size") || "Confirm with the seller"]];
  return fields.filter(([, value]) => value).map(([label, value]) => `<div class="detail-fact ${value.length > 75 ? "full" : ""}"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join("");
}
function openProduct(slug, requestedTab = "reels") {
  const item = items().find((entry) => (entry.slug || entry.id) === slug);
  if (!item) return;
  const imageList = photos(item);
  const overlay = createDialog(item.title, `<div class="detail-layout"><div class="detail-visual">${photo(item) ? `<img class="detail-image" src="${esc(photo(item))}" alt="${esc(item.title)}">` : ""}${imageList.length > 1 ? `<div class="image-thumbnails" aria-label="Product photos">${imageList.map((entry, index) => `<button data-photo="${index}" class="${index === 0 ? "selected" : ""}" aria-label="Product photo ${index + 1}"><img src="${esc(mediaUrl(entry.filename))}" alt="" loading="lazy"></button>`).join("")}</div>` : ""}<p class="source-note">Original seller imagery · ${sourceCount(item)} source ${sourceCount(item) === 1 ? "post" : "posts"} grouped for this product.</p>${item.grouping?.evidence ? `<p class="source-note">${esc(text(item.grouping.evidence))}</p>` : ""}</div><div class="detail-info"><p class="detail-intro">${esc(observed(item) || "Discover this outfit in its original seller photos and video.")}</p><div class="detail-tabs" role="tablist"><button data-detail-panel="reels" role="tab">Watch the outfit${reels(item).length ? ` (${reels(item).length})` : ""}</button><button data-detail-panel="tryon" role="tab">See it on you <span>↗</span></button></div><div id="reels-panel"></div><div id="tryon-panel" hidden></div><details class="garment-details" open><summary>Garment details & embroidery</summary><div class="detail-facts">${detailFacts(item)}</div></details></div></div>`);
  $$("[data-photo]", overlay).forEach((button) => button.addEventListener("click", () => { $(".detail-image", overlay).src = mediaUrl(imageList[Number(button.dataset.photo)].filename); $$("[data-photo]", overlay).forEach((candidate) => candidate.classList.toggle("selected", candidate === button)); }));
  let reelLoaded = false;
  const setTab = (tab) => {
    const isTryon = tab === "tryon";
    if (isTryon) $("#reels-panel video", overlay)?.pause();
    $("#reels-panel", overlay).hidden = isTryon;
    $("#tryon-panel", overlay).hidden = !isTryon;
    $$("[data-detail-panel]", overlay).forEach((button) => { const active = button.dataset.detailPanel === tab; button.classList.toggle("selected", active); button.setAttribute("aria-selected", String(active)); });
    if (!isTryon && !reelLoaded) { renderReels(item, overlay); reelLoaded = true; }
  };
  $$("[data-detail-panel]", overlay).forEach((button) => button.addEventListener("click", () => setTab(button.dataset.detailPanel)));
  renderTryon(item, overlay);
  setTab(requestedTab);
  if (requestedTab === "tryon") $(".detail-tabs", overlay).scrollIntoView({ block: "start" });
}
function renderReels(item, overlay, index = 0) {
  const list = reels(item);
  const panel = $("#reels-panel", overlay);
  if (!list.length) { panel.innerHTML = '<p class="detail-intro">No matching Reel is attached to this product yet.</p>'; return; }
  const entry = list[index];
  const url = instagramUrl(entry.url);
  const local = entry.filename && /\.(mp4|webm|mov)$/i.test(entry.filename) ? mediaUrl(entry.filename) : "";
  $("video", panel)?.pause();
  panel.innerHTML = `${list.length > 1 ? `<div class="reel-selector">${list.map((_, position) => `<button data-reel="${position}" class="${position === index ? "selected" : ""}">Reel ${position + 1}</button>`).join("")}</div>` : ""}${local || url ? `<div class="reel-player">${local ? `<video controls playsinline preload="metadata" ${photo(item) ? `poster="${esc(photo(item))}"` : ""} src="${esc(local)}"></video><div class="reel-controls"><button type="button" class="button button-soft reel-play">Play Reel <span aria-hidden="true">▷</span></button><p class="reel-playback-message" role="status"></p></div>` : `<div class="reel-fallback"><p>A playable video is not available locally for this Reel. Instagram may require you to open it in your browser.</p><a class="button button-outline" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Watch on Instagram ↗</a><details><summary>Try the embedded Instagram player</summary><iframe src="${esc(`${url}embed/`)}" title="${esc(item.title)} — seller Reel" loading="lazy" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></details></div>`}<p class="reel-caption"><span>${entry.mixedProducts ? "Multi-look Reel · contains this garment and other outfits" : local ? "Original seller Reel · saved video" : "Original Instagram Reel · external player"}</span>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open original ↗</a>` : ""}</p></div>` : '<p class="detail-intro">This source does not have a playable video URL. Add its original Instagram Reel during product review.</p>'}${entry.approval !== "seller-confirmed" ? '<p class="reel-status">Matched from the source content. Seller confirmation is pending in this private preview.</p>' : ""}`;
  $$("[data-reel]", panel).forEach((button) => button.addEventListener("click", () => renderReels(item, overlay, Number(button.dataset.reel))));
  const video = $("video", panel), play = $(".reel-play", panel), status = $(".reel-playback-message", panel);
  if (video && play) {
    play.addEventListener("click", async () => {
      try { if (video.paused) await video.play(); else video.pause(); status.textContent = ""; }
      catch { status.textContent = "Playback could not start here. Try the video controls or open the original Reel."; }
    });
    video.addEventListener("play", () => { play.innerHTML = 'Pause Reel <span aria-hidden="true">Ⅱ</span>'; });
    const paused = () => { play.innerHTML = 'Play Reel <span aria-hidden="true">▷</span>'; };
    video.addEventListener("pause", paused); video.addEventListener("ended", paused);
    video.addEventListener("error", () => { status.textContent = "This saved video could not be played. Open the original Reel using the link below."; play.disabled = true; });
  }
}
function renderTryon(item, overlay) {
  const batchId = state.activeBatch.id;
  const itemSlug = item.slug || item.id;
  overlay.dataset.batchId = batchId;
  overlay.dataset.itemSlug = itemSlug;
  const storedReference = getTryonReference(batchId, itemSlug);
  const previous = storedReference?.provider === "chatgpt" ? storedReference : null;
  if (previous) state.requestId = previous.requestId;
  const config = state.tryon;
  const chatgptConfigured = config?.provider === "chatgpt" && config?.enabled === true;
  const enabled = chatgptConfigured && item.tryOn?.eligible !== false;
  const providerChanging = config?.provider && config.provider !== "chatgpt";
  const reason = item.tryOn?.eligible === false ? item.tryOn.reason : providerChanging ? "Preview generation is being switched to your signed-in ChatGPT account. It will be available when that connection is ready." : config?.reason || config?.message || "Sign in to ChatGPT in this workspace to enable image preview generation.";
  $("#tryon-panel", overlay).innerHTML = `<section class="tryon-card"><h3>A little more you.</h3><p>Choose a clear, full-length photo with your arms slightly away from your body. We’ll use this outfit as the garment reference.</p>${!enabled ? `<div class="provider-state"><strong>${item.tryOn?.eligible === false ? "This product needs a better reference" : providerChanging ? "Switching to ChatGPT previews" : "ChatGPT preview setup is needed"}</strong>${esc(text(reason))}</div>` : ""}<div class="upload-zone" id="upload-zone" tabindex="0" role="group" aria-label="Choose, drop or paste your photo"><span aria-hidden="true">↑</span><strong>Choose your photo</strong><small>JPEG, PNG or WebP · up to ${Math.round((config?.maxUploadBytes || 8 * 1024 * 1024) / 1024 / 1024)} MB<br>Previewed locally until you generate.</small><input id="person-photo" type="file" accept="image/jpeg,image/png,image/webp" aria-label="Choose your full-length photo"><p class="upload-help">Or drop a photo here, or paste a copied image with ⌘V / Ctrl+V.</p></div><label class="consent"><input id="tryon-consent" type="checkbox"><span>I have permission to use this photo and agree to send it with this outfit to ChatGPT using this workspace account to generate one preview.</span></label><button id="generate-tryon" class="button button-primary button-block" disabled>Generate 1 preview via ChatGPT <span>→</span></button><div class="tryon-meta">${enabled ? "Uses the signed-in ChatGPT account · account usage limits apply." : "Preview generation will be available after ChatGPT setup is complete."}</div><p class="tryon-message" id="tryon-message" role="status"></p><div class="tryon-result" id="tryon-result"></div><p class="model-quality-note">AI preview of appearance, not a fit or embroidery guarantee. Use the original seller imagery for garment details.</p></section>`;
  const uploadInput = $("#person-photo", overlay);
  const consent = $("#tryon-consent", overlay);
  const generate = $("#generate-tryon", overlay);
  const updateButton = () => { generate.disabled = !enabled || !state.upload || !consent.checked || Boolean(state.tryonJob && !done(state.tryonJob)); };
  const zone = $("#upload-zone", overlay);
  let selection = 0;
  const choosePhoto = () => {
    if (uploadInput.disabled) return;
    try { uploadInput.click(); }
    catch { $("#tryon-message", overlay).textContent = "The file picker could not open here. Drop a photo into this box, paste a copied image, or open this catalogue in your browser."; }
  };
  zone.addEventListener("click", (event) => { if (event.target !== uploadInput && !event.target.closest(".upload-help")) choosePhoto(); });
  zone.addEventListener("keydown", (event) => { if (event.target === zone && ["Enter", " "].includes(event.key)) { event.preventDefault(); choosePhoto(); } });
  const selectPhoto = async (file) => {
    if (!file || uploadInput.disabled) return;
    const currentSelection = ++selection;
    const savedReference = getTryonReference(batchId, itemSlug);
    const reference = savedReference?.provider === "chatgpt" ? savedReference : null;
    const recoverRequest = reference && (!reference.jobId || ["submitting", "submission-unknown", "timed-out"].includes(reference.status));
    state.upload = null; state.requestId = recoverRequest ? reference.requestId : null;
    consent.checked = false; consent.disabled = false; generate.disabled = true;
    generate.innerHTML = recoverRequest ? 'Recover this existing request <span>↻</span>' : 'Generate 1 preview via ChatGPT <span>→</span>';
    const status = $("#tryon-message", overlay);
    status.textContent = "";
    $("img", zone)?.remove(); zone.classList.remove("has-photo"); $("strong", zone).textContent = "Choose your photo";
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) { status.textContent = "Choose a JPEG, PNG or WebP image."; uploadInput.value = ""; return; }
    if (file.size > (config?.maxUploadBytes || 8 * 1024 * 1024)) { status.textContent = "This photo is too large. Choose a smaller image."; uploadInput.value = ""; return; }
    try {
      const dataUri = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error("Unable to read this photo.")); reader.readAsDataURL(file); });
      const image = await new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error("This file could not be read as a photo. Choose a valid JPEG, PNG or WebP image.")); image.src = dataUri; });
      if (state.dialog !== overlay || currentSelection !== selection) return;
      const { naturalWidth: width, naturalHeight: height } = image;
      if (width < 15 || height < 15 || width > 16384 || height > 16384 || width * height > 40_000_000 || width / height > 16 || height / width > 16) throw new Error("Choose a photo at least 15 × 15 pixels, within 40 megapixels and a 1:16 to 16:1 aspect ratio.");
      state.upload = dataUri; state.requestId ||= crypto.randomUUID();
      if (!recoverRequest) saveTryonReference(batchId, itemSlug, null);
      clearTimeout(state.tryonTimer); state.tryonJob = null;
      let preview = $("img", zone);
      if (!preview) { preview = document.createElement("img"); preview.alt = "Your selected photo, previewed locally"; zone.prepend(preview); }
      preview.src = dataUri; zone.classList.add("has-photo");
      $("strong", zone).textContent = "Change photo";
      $("#tryon-result", overlay).replaceChildren();
      consent.checked = false; updateButton();
    } catch (error) { if (state.dialog === overlay && currentSelection === selection) { status.textContent = error.message; uploadInput.value = ""; } }
  };
  uploadInput.addEventListener("change", () => selectPhoto(uploadInput.files?.[0]));
  zone.addEventListener("dragover", (event) => { if (!uploadInput.disabled && event.dataTransfer?.types.includes("Files")) { event.preventDefault(); zone.classList.add("drag-over"); } });
  zone.addEventListener("dragleave", () => zone.classList.remove("drag-over"));
  zone.addEventListener("drop", (event) => {
    event.preventDefault(); zone.classList.remove("drag-over");
    if (uploadInput.disabled) return;
    if (event.dataTransfer?.files.length !== 1) { $("#tryon-message", overlay).textContent = "Choose one photo at a time."; return; }
    selectPhoto(event.dataTransfer.files[0]);
  });
  overlay.addEventListener("paste", (event) => {
    if ($("#tryon-panel", overlay).hidden || uploadInput.disabled) return;
    const image = [...(event.clipboardData?.items || [])].find((item) => item.kind === "file" && item.type.startsWith("image/"));
    if (image) { event.preventDefault(); selectPhoto(image.getAsFile()); }
  });
  consent.addEventListener("change", updateButton);
  generate.addEventListener("click", async () => {
    if (!enabled || !state.upload || !consent.checked || generate.disabled) return;
    generate.disabled = true; uploadInput.disabled = true; consent.disabled = true;
    const requestId = state.requestId || (state.requestId = crypto.randomUUID());
    saveTryonReference(batchId, itemSlug, { requestId, jobId: getTryonReference(batchId, itemSlug)?.jobId || null, status: "submitting", provider: "chatgpt" });
    $("#tryon-message", overlay).innerHTML = '<span class="spinner" aria-hidden="true"></span>Creating one preview with ChatGPT…';
    try {
      const job = await api("/api/tryon", { method: "POST", body: JSON.stringify({ batchId, itemSlug, personImage: state.upload, consent: true, requestId }) });
      saveTryonReference(batchId, itemSlug, { requestId, jobId: job.id, status: job.status, provider: "chatgpt" });
      if (state.dialog !== overlay) return;
      state.tryonJob = job;
      showTryonJob(job, overlay, updateButton);
    } catch (error) {
      if (state.dialog !== overlay) return;
      $("#tryon-message", overlay).textContent = `${error.message} Retrying uses the same request ID to recover an accepted request rather than start another generation.`;
      uploadInput.disabled = false; consent.disabled = false; updateButton();
    }
  });
  if (chatgptConfigured && previous?.jobId) {
    uploadInput.disabled = true; consent.disabled = true;
    $("#tryon-message", overlay).innerHTML = '<span class="spinner" aria-hidden="true"></span>Retrieving your existing try-on…';
    api(`/api/tryon/${encodeURIComponent(previous.jobId)}`).then((job) => {
      if (state.dialog === overlay) showTryonJob(job, overlay, updateButton);
    }).catch((error) => {
      if (state.dialog !== overlay) return;
      $("#tryon-message", overlay).textContent = `Unable to retrieve the earlier request: ${error.message} Re-select the same photo to recover it with the same request ID.`;
      uploadInput.disabled = false; consent.disabled = false;
    });
  } else if (chatgptConfigured && previous) {
    $("#tryon-message", overlay).textContent = "An earlier request may already have been accepted. Re-select the same photo to recover it. The existing request ID will be reused.";
  }
}
function safeOutputUrl(value) {
  if (typeof value !== "string" || !value) return "";
  try { const url = new URL(value, location.origin); return ["https:", "http:"].includes(url.protocol) && (url.origin === location.origin || url.protocol === "https:") ? url.href : ""; } catch { return ""; }
}
function showTryonJob(job, overlay, updateButton) {
  if (state.dialog !== overlay) return;
  rememberTryonJob(job, overlay);
  state.tryonJob = job;
  const status = $("#tryon-message", overlay);
  const output = safeOutputUrl(job.outputUrl || job.result?.outputUrl || "");
  if (successful(job) && output) {
    status.textContent = "Your virtual try-on is ready.";
    $("#tryon-result", overlay).innerHTML = `<img src="${esc(output)}" alt="AI virtual try-on of the selected outfit"><p class="result-caption">AI-generated preview. Compare against the original garment before making a purchase.</p><div class="tryon-result-actions"><a class="text-button" href="${esc(output)}" download="virtual-try-on.png" target="_blank" rel="noopener">Download preview ↗</a><button class="text-button" id="delete-tryon">Delete photo & result</button></div>`;
    $("#delete-tryon", overlay).addEventListener("click", async (event) => {
      event.target.disabled = true;
      try {
        await api(`/api/tryon/${encodeURIComponent(job.id)}`, { method: "DELETE" });
        saveTryonReference(overlay.dataset.batchId, overlay.dataset.itemSlug, null);
        if (state.dialog !== overlay) return;
        state.upload = null; state.tryonJob = null; state.requestId = null;
        $("#tryon-result", overlay).replaceChildren();
        $("#upload-zone img", overlay)?.remove();
        $("#upload-zone", overlay).classList.remove("has-photo");
        $("#upload-zone strong", overlay).textContent = "Choose your photo";
        $("#person-photo", overlay).value = ""; $("#person-photo", overlay).disabled = false;
        $("#tryon-consent", overlay).checked = false; $("#tryon-consent", overlay).disabled = false;
        status.textContent = "The local photo and generated result were deleted."; updateButton();
      } catch (error) { status.textContent = error.message; event.target.disabled = false; }
    });
    // A completed request remains locked to this photo. A new upload creates a new request ID.
    $("#person-photo", overlay).disabled = false;
    $("#generate-tryon", overlay).disabled = true;
    $("#generate-tryon", overlay).textContent = "Try-on generated";
  } else if (done(job)) {
    if (["deleted", "expired"].includes(job.status)) saveTryonReference(overlay.dataset.batchId, overlay.dataset.itemSlug, null);
    status.textContent = text(job.error?.message || job.error || "ChatGPT did not return a usable preview.");
    if (["submission-unknown", "timed-out"].includes(job.status)) $("#generate-tryon", overlay).textContent = "Check this existing request";
    $("#person-photo", overlay).disabled = false; $("#tryon-consent", overlay).disabled = false; updateButton();
  } else {
    $("#person-photo", overlay).disabled = true;
    $("#tryon-consent", overlay).disabled = true;
    $("#generate-tryon", overlay).disabled = true;
    status.innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(text(job.message || "Your try-on is being generated. This can take a moment."))}`;
    clearTimeout(state.tryonTimer);
    state.tryonTimer = setTimeout(async () => {
      try { const next = await api(`/api/tryon/${encodeURIComponent(job.id)}`); showTryonJob(next, overlay, updateButton); }
      catch (error) { if (state.dialog === overlay) { status.textContent = `Could not refresh generation status: ${error.message}`; state.tryonTimer = setTimeout(() => showTryonJob(job, overlay, updateButton), 5000); } }
    }, 3000);
  }
}
function openReview(slug) {
  const item = items().find((entry) => (entry.slug || entry.id) === slug);
  if (!item) return;
  const currentReel = reels(item)[0];
  const fields = [["price", "Price", "e.g. ₹8,500"], ["size", "Available sizes", "e.g. S, M, L / made to measure"], ["fabric", "Fabric", "Confirmed fabric composition"], ["work", "Embroidery / work", "Confirmed embroidery technique"], ["availability", "Availability", "e.g. In stock / made to order"], ["delivery", "Delivery", "e.g. Ships in 7–10 days"]];
  const overlay = createDialog("Review this product", `<form id="item-form" class="review-form"><div class="review-context">${photo(item) ? `<img src="${esc(photo(item))}" alt="${esc(item.title)}">` : ""}<div><p class="eyebrow">${sourceCount(item)} SOURCE ${sourceCount(item) === 1 ? "POST" : "POSTS"} · ${reels(item).length} REELS</p><h3>${esc(item.title)}</h3><p>${esc(observed(item))}</p>${item.grouping?.evidence ? `<p>${esc(text(item.grouping.evidence))}</p>` : ""}</div></div><p class="small muted">Enter details confirmed by the seller. Visual observations are kept separately.</p><div class="form-grid">${fields.map(([key, label, placeholder]) => `<label class="field"><span>${label}</span><input name="${key}" value="${esc(fact(item, key))}" placeholder="${esc(placeholder)}"></label>`).join("")}</div><section class="review-reel"><p class="eyebrow">MATCH THE ORIGINAL REEL</p><label class="field"><span>Instagram Reel URL</span><input name="reelUrl" type="url" value="${esc(currentReel?.url || "")}" placeholder="https://www.instagram.com/reel/..."></label><label class="consent"><input name="reelConfirmed" type="checkbox" ${currentReel?.approval === "seller-confirmed" ? "checked" : ""}><span>The seller confirmed this Reel shows the exact same garment.</span></label></section><div class="review-actions"><p class="message" role="status"></p><div><button type="submit" class="button button-outline">Save details</button><button type="button" class="button button-primary" id="approve-product">Approve product →</button></div></div></form>`);
  const submit = async (approveForPublish = false) => {
    const form = $("#item-form", overlay);
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    const buttons = $$(".review-actions button", overlay); buttons.forEach((button) => { button.disabled = true; });
    const batchId = state.activeBatch.id;
    const status = $(".message", overlay);
    try {
      await api(`/api/batches/${encodeURIComponent(batchId)}/items/${encodeURIComponent(item.slug || item.id)}`, { method: "PATCH", body: JSON.stringify({ facts: Object.fromEntries(fields.map(([key]) => [key, data.get(key)])), reelUrl: data.get("reelUrl"), reelConfirmed: data.get("reelConfirmed") === "on", approveForPublish }) });
      await refreshBatches(batchId);
      if (state.dialog === overlay) status.textContent = approveForPublish ? "Product approved." : "Seller details saved.";
    } catch (error) { status.textContent = error.message; }
    finally { buttons.forEach((button) => { button.disabled = false; }); }
  };
  $("#item-form", overlay).addEventListener("submit", (event) => { event.preventDefault(); submit(); });
  $("#approve-product", overlay).addEventListener("click", () => submit(true));
}
document.addEventListener("keydown", (event) => {
  if (!state.dialog) return;
  if (event.key === "Escape") { event.preventDefault(); closeDialog(); }
  if (event.key === "Tab") {
    const focusable = $$("button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), iframe", state.dialog).filter((element) => element.getClientRects().length);
    const first = focusable[0], last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
});
$$("[data-view]").forEach((button) => button.addEventListener("click", () => setView(button.dataset.view)));
$("#preview-button").addEventListener("click", () => setView("catalogue"));
$("#back-to-studio").addEventListener("click", () => setView("studio"));
$("#store-name").addEventListener("click", (event) => { event.preventDefault(); $("#shop-search").focus(); });
$("#refresh-batches").addEventListener("click", () => refreshBatches().catch((error) => message(error.message)));
$("#import-form").addEventListener("submit", (event) => { event.preventDefault(); startPipeline(); });
$("#import-only-button").addEventListener("click", () => startPipeline(true));
$("#analyze-button").addEventListener("click", async () => {
  if (!state.activeBatch) return;
  $("#analyze-button").disabled = true; message();
  try { rememberJob(await api("/api/pipeline/analyze", { method: "POST", body: JSON.stringify({ batchId: state.activeBatch.id }) })); }
  catch (error) { message(error.message); renderCapabilities(); }
});
for (const [id, tab] of [["products-tab", "products"], ["excluded-tab", "excluded"]]) $(`#${id}`).addEventListener("click", () => { state.collectionTab = tab; renderOperator(); });
$("#shop-search").addEventListener("input", (event) => { state.query = event.target.value; renderShop(); });
async function init() {
  const params = new URLSearchParams(location.search);
  state.view = params.get("view") === "catalogue" ? "catalogue" : "studio";
  const requestedBatch = params.get("batch");
  const results = await Promise.allSettled([refreshBatches(requestedBatch), api("/api/pipeline"), api("/api/tryon/config")]);
  if (results[0].status === "rejected") { message(`Unable to load collections: ${results[0].reason.message}`); renderStats(); renderOperator(); renderShop(); }
  if (results[1].status === "fulfilled") { state.capabilities = results[1].value.capabilities || {}; state.jobs = results[1].value.jobs || []; }
  else state.pipelineError = `The catalogue pipeline is unavailable: ${results[1].reason.message}`;
  if (results[2].status === "fulfilled") state.tryon = results[2].value;
  else state.tryon = { enabled: false, reason: `Try-on configuration could not be loaded: ${results[2].reason.message}` };
  renderCapabilities(); renderJobs(); scheduleJobs(); setView(state.view);
}
init().catch((error) => message(error.message));
