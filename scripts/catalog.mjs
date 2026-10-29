#!/usr/bin/env node

/**
 * Operator-first catalogue pipeline.
 *
 * No external service or model is required. It preserves a factual audit trail:
 * visual observations are separate from seller-confirmed commercial facts.
 */
import { copyFile, cp, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const WORKSPACE = path.join(ROOT, "workspace", "batches");
const DIST = path.join(ROOT, "dist");
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

function required(value, label) {
  if (!value) throw new Error(`Missing ${label}.`);
  return value;
}

function arg(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function slugify(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

function idFor(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function unknownFact() {
  return { value: null, status: "unknown", evidence: "Requires seller confirmation." };
}

function observedFact(value, evidence) {
  return { value, status: "observed", evidence };
}

function validInstagramPermalink(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    return host === "instagram.com" && /^\/(reel|p|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>'\"]/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", "\"": "&quot;"
  })[character]);
}

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function writeJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(data, null, 2)}\n`);
}

function batchPath(batch) {
  return path.join(WORKSPACE, batch);
}

function itemFromEntry(entry, filename) {
  const title = entry.title || `Untitled ${path.parse(filename).name}`;
  return {
    id: idFor(`${entry.source}:${entry.slug || title}`),
    slug: entry.slug || slugify(title),
    title,
    state: "needs-seller-review",
    source: {
      originalPath: entry.source,
      importedAt: new Date().toISOString(),
      filename
    },
    media: [
      { kind: "source-photo", filename, approval: "pending" },
      ...(entry.reelUrl ? [{
        kind: "instagram-reel",
        url: entry.reelUrl,
        approval: entry.reelApproval || "pending",
        role: "product-video"
      }] : [])
    ],
    facts: {
      colour: observedFact(entry.observations?.[0] || "", "Visual observation from source image."),
      silhouette: observedFact(entry.observations?.[1] || "", "Visual observation from source image."),
      visibleDesign: observedFact(entry.observations?.[2] || "", "Visual observation from source image."),
      price: unknownFact(),
      size: unknownFact(),
      fabric: unknownFact(),
      work: unknownFact(),
      availability: unknownFact(),
      delivery: unknownFact()
    },
    notes: [
      "Do not publish as a sale listing until price, size, fabric, work and availability are seller-confirmed.",
      "Source image retained for design verification."
    ],
    audit: [{ at: new Date().toISOString(), action: "intake-created", actor: "catalog-cli" }]
  };
}

async function intake() {
  const manifestPath = required(arg("--manifest"), "--manifest path");
  const batch = required(arg("--batch"), "--batch name");
  const manifest = await readJson(path.resolve(manifestPath));
  const destination = batchPath(batch);
  const mediaDir = path.join(destination, "media");
  await mkdir(mediaDir, { recursive: true });

  const imported = [];
  for (const entry of manifest.items) {
    const source = required(entry.source, "item source");
    const extension = path.extname(source).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(extension)) throw new Error(`Unsupported image: ${source}`);
    const filename = `${entry.slug || slugify(path.parse(source).name)}${extension}`;
    await copyFile(source, path.join(mediaDir, filename));
    imported.push(itemFromEntry(entry, filename));
  }

  const batchRecord = {
    id: batch,
    createdAt: new Date().toISOString(),
    seller: manifest.seller,
    collection: manifest.collection,
    status: "review-required",
    items: imported
  };
  await writeJson(path.join(destination, "batch.json"), batchRecord);
  console.log(`Imported ${imported.length} item(s) into ${destination}`);
}

async function review() {
  const batch = required(arg("--batch"), "--batch name");
  const record = await readJson(path.join(batchPath(batch), "batch.json"));
  console.log(`\\n${record.collection.name} — ${record.items.length} item(s)`);
  for (const item of record.items) {
    const missing = Object.entries(item.facts)
      .filter(([, fact]) => fact.status === "unknown")
      .map(([field]) => field)
      .join(", ");
    console.log(`- ${item.title} [${item.state}]`);
    console.log(`  Seller confirmation required: ${missing}`);
  }
}

function factRows(item) {
  const labels = { colour: "Visual summary", silhouette: "Garment shape", visibleDesign: "Visible design", price: "Price", size: "Sizes", fabric: "Fabric", work: "Work", availability: "Availability", delivery: "Delivery" };
  return Object.entries(item.facts).map(([key, fact]) => {
    const value = fact.value || "Seller confirmation required";
    return `<dt>${escapeHtml(labels[key])}</dt><dd class="${fact.status}">${escapeHtml(value)}${fact.status !== "seller-confirmed" ? " <small>(" + escapeHtml(fact.status) + ")</small>" : ""}</dd>`;
  }).join("\n");
}

function reelSection(item) {
  const reel = item.media.find((media) => media.kind === "instagram-reel");
  if (!reel) return "";
  if (!validInstagramPermalink(reel.url)) {
    return `<section class="reel"><h2>Garment video</h2><p class="notice">The supplied Instagram URL is not a supported public permalink. Replace it with the original Reel URL before publishing.</p></section>`;
  }
  const pendingNotice = reel.approval !== "seller-confirmed"
    ? `<p class="notice"><strong>PRIVATE REVIEW ONLY · UNVERIFIED REEL-TO-GARMENT MATCH.</strong> This Reel is from the source public profile, but the seller has not yet confirmed that it shows this exact garment. Do not carry it into a customer-facing export.</p>`
    : `<p>This Reel is embedded from the seller’s public Instagram account. It remains hosted by Instagram.</p>`;
  return `<section class="reel"><p class="eyebrow">GARMENT IN MOTION</p><h2>Watch the seller’s Reel</h2>${pendingNotice}<blockquote class="instagram-media" data-instgrm-permalink="${escapeHtml(reel.url)}" data-instgrm-version="14"><a href="${escapeHtml(reel.url)}" target="_blank" rel="noreferrer">Watch this garment on Instagram</a></blockquote><noscript><a class="text-link" href="${escapeHtml(reel.url)}" target="_blank" rel="noreferrer">Watch on Instagram ↗</a></noscript></section>`;
}

function productPage({ item, collection, mediaRelative, whatsappNumber }) {
  const message = encodeURIComponent(`Hi, I am interested in ${item.title}. Please share price, sizes and availability.`);
  const whatsapp = whatsappNumber ? `<a class="button" href="https://wa.me/${whatsappNumber.replace(/\\D/g, "")}?text=${message}">Ask on WhatsApp</a>` : "";
  const hasRenderableReel = item.media.some((media) => media.kind === "instagram-reel" && validInstagramPermalink(media.url));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(item.title)}</title><link rel="stylesheet" href="../styles.css"></head><body><main class="product"><a class="back" href="../index.html">← ${escapeHtml(collection.name)}</a><img src="${mediaRelative}" alt="${escapeHtml(item.title)}"><section><p class="eyebrow">PRIVATE REVIEW DRAFT · SOURCE MODEL IMAGE</p><h1>${escapeHtml(item.title)}</h1><p class="notice">The main image is the seller’s original Reel frame with a real model. Commercial facts must be confirmed by the seller before customer publication.</p><dl>${factRows(item)}</dl>${whatsapp}</section>${reelSection(item)}</main>${hasRenderableReel ? '<script async src="https://www.instagram.com/embed.js"></script>' : ""}</body></html>`;
}

function indexPage({ record }) {
  const cards = record.items.map((item) => `<article><a href="products/${item.slug}.html"><img src="media/${item.media[0].filename}" alt="${escapeHtml(item.title)}"><p class="eyebrow">REVIEW REQUIRED</p><h2>${escapeHtml(item.title)}</h2><p>${escapeHtml(item.facts.visibleDesign.value || "Seller confirmation required")}</p></a></article>`).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(record.collection.name)}</title><link rel="stylesheet" href="styles.css"></head><body><main><header><p class="eyebrow">${escapeHtml(record.seller.name)}</p><h1>${escapeHtml(record.collection.name)}</h1><p>${escapeHtml(record.collection.description)}</p><p class="notice">Private operator preview. Facts shown as observed are image-only observations, not seller-confirmed product claims.</p></header><section class="grid">${cards}</section></main></body></html>`;
}

const styles = `:root{font-family:ui-sans-serif,system-ui,sans-serif;color:#251e23;background:#fbf8f8}*{box-sizing:border-box}body{margin:0}main{max-width:1160px;margin:auto;padding:48px 24px}header{max-width:760px;margin-bottom:32px}h1{font-family:Georgia,serif;font-size:clamp(2.2rem,5vw,4.6rem);margin:.15em 0}h2{font-family:Georgia,serif;margin:.25em 0}.eyebrow{letter-spacing:.12em;font-size:.72rem;font-weight:700;color:#875267}.notice{border-left:3px solid #b8788e;background:#f4e8eb;padding:14px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:22px}article{background:white;border:1px solid #eadde1;box-shadow:0 3px 16px #3e1f2912}article a{color:inherit;text-decoration:none;display:block;padding-bottom:18px}article p,article h2{padding:0 16px}article img{display:block;width:100%;aspect-ratio:3/4;object-fit:cover}.product{display:grid;grid-template-columns:minmax(0,1fr) minmax(280px,420px);gap:42px}.product>img{width:100%;max-height:82vh;object-fit:contain;background:white}.back{grid-column:1/-1;color:#875267}.product section{align-self:center}.product h1{font-size:2.4rem}dl{display:grid;grid-template-columns:140px 1fr;gap:12px;margin:26px 0}dt{font-weight:700}dd{margin:0}.unknown{color:#7b5660}.observed{color:#614751}.button{display:inline-block;background:#40212e;color:white;text-decoration:none;padding:13px 18px;border-radius:4px}.text-link{color:#875267;font-weight:700}.reel{grid-column:1/-1;max-width:560px;background:#fff;border:1px solid #eadde1;padding:24px}.reel .instagram-media{min-width:0!important;margin:16px auto!important;width:100%!important}.reel h2,.reel p{padding:0}@media(max-width:720px){main{padding:28px 16px}.product{grid-template-columns:1fr;gap:22px}dl{grid-template-columns:110px 1fr}}`;

async function build() {
  const batch = required(arg("--batch"), "--batch name");
  const source = batchPath(batch);
  const record = await readJson(path.join(source, "batch.json"));
  const target = path.join(DIST, batch);
  await mkdir(path.join(target, "products"), { recursive: true });
  await cp(path.join(source, "media"), path.join(target, "media"), { recursive: true });
  await writeFile(path.join(target, "styles.css"), styles);
  await writeFile(path.join(target, "index.html"), indexPage({ record }));
  for (const item of record.items) {
    await writeFile(path.join(target, "products", `${item.slug}.html`), productPage({
      item,
      collection: record.collection,
      mediaRelative: `../media/${item.media[0].filename}`,
      whatsappNumber: record.seller.whatsappNumber
    }));
  }
  console.log(`Built private preview: ${target}/index.html`);
}

async function demo() {
  const batch = "bridal-reference-demo";
  const manifest = path.join(ROOT, "examples", "demo-intake.json");
  process.argv = [process.argv[0], process.argv[1], "intake", "--manifest", manifest, "--batch", batch];
  await intake();
  process.argv = [process.argv[0], process.argv[1], "build", "--batch", batch];
  await build();
  process.argv = [process.argv[0], process.argv[1], "review", "--batch", batch];
  await review();
}

const command = process.argv[2];
try {
  if (command === "intake") await intake();
  else if (command === "review") await review();
  else if (command === "build") await build();
  else if (command === "demo") await demo();
  else throw new Error("Usage: npm run intake -- --manifest examples/demo-intake.json --batch batch-id | npm run review -- --batch batch-id | npm run build -- --batch batch-id | npm run demo");
} catch (error) {
  console.error(`Catalog pipeline failed: ${error.message}`);
  process.exitCode = 1;
}
