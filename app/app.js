const state = { batches: [], activeBatch: null };
const $ = (selector) => document.querySelector(selector);

function escape(value = "") { const node = document.createElement("span"); node.textContent = value; return node.innerHTML; }
function photo(item) { return `/media/${state.activeBatch.id}/${item.media.find((media) => media.kind === "source-photo").filename}`; }
function reel(item) { return item.media.find((media) => media.kind === "instagram-reel"); }
function unknownCount(item) { return Object.values(item.facts).filter((fact) => fact.status !== "seller-confirmed").length; }

async function api(url, options) {
  const response = await fetch(url, { headers: { "content-type": "application/json" }, ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function renderStats() {
  const items = state.activeBatch?.items || [];
  $("#stats").innerHTML = [
    [state.batches.reduce((total, batch) => total + batch.itemCount, 0), "garments in local workspace"],
    [items.filter((item) => item.state === "approved-for-publish").length, "approved in active batch"],
    [items.reduce((total, item) => total + unknownCount(item), 0), "facts waiting for seller confirmation"]
  ].map(([value, label]) => `<div class="stat"><strong>${value}</strong><span>${label}</span></div>`).join("");
}

function renderBatches() {
  $("#batch-list").innerHTML = state.batches.map((batch) => `<button class="batch ${batch.id === state.activeBatch?.id ? "active" : ""}" data-batch="${escape(batch.id)}"><strong>${escape(batch.collection.name)}</strong><small>${batch.itemCount} garments · ${escape(batch.seller.name)}</small></button>`).join("");
  document.querySelectorAll("[data-batch]").forEach((button) => button.addEventListener("click", () => loadBatch(button.dataset.batch)));
}

function renderReview() {
  const content = $("#review-content");
  if (!state.activeBatch) { content.hidden = true; return; }
  $("#review-empty").hidden = true; content.hidden = false;
  content.innerHTML = `<div class="review-head"><div><p class="eyebrow">${escape(state.activeBatch.seller.name)}</p><h2>${escape(state.activeBatch.collection.name)}</h2><p>${escape(state.activeBatch.collection.description)}</p></div><div class="header-state"><span class="dot"></span> ${state.activeBatch.status}</div></div><div class="item-grid">${state.activeBatch.items.map((item) => `<article class="item-card"><button class="item-select" data-item="${escape(item.slug)}"><img src="${photo(item)}" alt="${escape(item.title)}"><div><p class="item-state">${item.state.replaceAll("-", " ")}</p><h3>${escape(item.title)}</h3><p class="item-summary">${unknownCount(item)} fields need confirmation${reel(item) ? " · Reel attached" : ""}</p></div></button></article>`).join("")}</div>`;
  document.querySelectorAll("[data-item]").forEach((button) => button.addEventListener("click", () => openDrawer(button.dataset.item)));
}

function factInput(key, label, item) { return `<label class="field"><span>${label}</span><input name="${key}" value="${escape(item.facts[key]?.value || "")}" placeholder="Seller confirmation required"></label>`; }

function openDrawer(slug) {
  const item = state.activeBatch.items.find((candidate) => candidate.slug === slug);
  const existing = document.querySelector(".drawer"); if (existing) existing.remove();
  const currentReel = reel(item);
  const drawer = document.createElement("aside"); drawer.className = "drawer";
  drawer.innerHTML = `<button class="drawer-close" aria-label="Close">×</button><img src="${photo(item)}" alt="${escape(item.title)}"><p class="eyebrow">PRODUCT REVIEW</p><h2>${escape(item.title)}</h2><p class="drawer-intro">Image observations stay separate from seller-confirmed product facts. Save facts only after the seller confirms them.</p><form id="item-form"><div class="form-grid">${factInput("price", "Price", item)}${factInput("size", "Sizes", item)}${factInput("fabric", "Fabric", item)}${factInput("work", "Embroidery / work", item)}${factInput("availability", "Availability", item)}${factInput("delivery", "Delivery", item)}</div><div class="reel-box"><p class="eyebrow">GARMENT REEL</p><label class="field wide"><span>Original public Instagram Reel URL</span><input name="reelUrl" value="${escape(currentReel?.url || "")}" placeholder="https://www.instagram.com/reel/..."></label><label class="check"><input type="checkbox" name="reelConfirmed" ${currentReel?.approval === "seller-confirmed" ? "checked" : ""}> Seller confirmed this Reel shows this exact garment</label></div><div class="actions"><button class="secondary" type="submit">Save review</button><button class="primary" type="button" id="approve">Approve for export</button></div><p class="message" aria-live="polite"></p></form>`;
  document.body.append(drawer);
  drawer.querySelector(".drawer-close").onclick = () => drawer.remove();
  const submit = async (approveForPublish = false) => {
    const form = new FormData(drawer.querySelector("form"));
    const facts = Object.fromEntries(["price", "size", "fabric", "work", "availability", "delivery"].map((key) => [key, form.get(key)]));
    const message = drawer.querySelector(".message");
    try {
      await api(`/api/batches/${state.activeBatch.id}/items/${item.slug}`, { method: "PATCH", body: JSON.stringify({ facts, reelUrl: form.get("reelUrl"), reelConfirmed: form.get("reelConfirmed") === "on", approveForPublish }) });
      await loadBatch(state.activeBatch.id); message.textContent = approveForPublish ? "Approved for export." : "Saved.";
    } catch (error) { message.textContent = error.message; }
  };
  drawer.querySelector("form").addEventListener("submit", (event) => { event.preventDefault(); submit(); });
  drawer.querySelector("#approve").addEventListener("click", () => submit(true));
}

async function loadBatch(id) { state.activeBatch = await api(`/api/batches/${id}`); renderStats(); renderBatches(); renderReview(); }
async function init() { state.batches = await api("/api/batches"); if (state.batches[0]) await loadBatch(state.batches[0].id); else renderStats(); }
init().catch((error) => { $("#review-empty").textContent = `Unable to load local workspace: ${error.message}`; });
