#!/usr/bin/env node
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_INSTAGRAM_RUNTIME } from "./lib/instagram.mjs";

// This checks a running local catalogue. It never submits a preview or edits a batch.
const catalogueUrl = new URL(process.env.CATALOGUE_URL || "http://127.0.0.1:4173/?view=catalogue&batch=prateekandchander-pipeline-proof-2026-11-14");
assert(["127.0.0.1", "localhost", "[::1]"].includes(catalogueUrl.hostname), "CATALOGUE_URL must point to a local catalogue.");
catalogueUrl.searchParams.set("view", "catalogue");
const batchId = catalogueUrl.searchParams.get("batch");
assert(batchId, "CATALOGUE_URL must include a batch query parameter.");

const playwrightModule = process.env.PLAYWRIGHT_MODULE || pathToFileURL(path.join(DEFAULT_INSTAGRAM_RUNTIME, "node_modules", "playwright", "index.mjs")).href;
const chromeExecutable = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const actionTimeout = 10_000;
const reelKinds = new Set(["instagram-reel", "video", "source-video"]);
const photoKinds = new Set(["source-photo", "model-image", "generated-image", "product-image"]);
const localReel = (entry) => entry.filename && /\.(mp4|webm|mov)$/i.test(entry.filename);

async function readLocal(pathname) {
  const url = new URL(pathname, catalogueUrl);
  assert.equal(url.origin, catalogueUrl.origin, "Fixtures must come from the local catalogue.");
  const response = await fetch(url, { signal: AbortSignal.timeout(actionTimeout) });
  assert(response.ok, `Unable to read local fixture ${url.pathname}: HTTP ${response.status}`);
  return response;
}

async function getFixtures() {
  const batch = await (await readLocal(`/api/batches/${encodeURIComponent(batchId)}`)).json();
  const products = batch.items || batch.products || [];
  assert(products.length, "The sample collection must contain at least one product.");
  const photo = products.flatMap((item) => item.media || []).find((entry) => entry.filename && photoKinds.has(entry.kind));
  assert(photo, "The sample collection must contain a local image for upload checks.");
  const response = await readLocal(`/media/${encodeURIComponent(batchId)}/${encodeURIComponent(photo.filename)}`);
  const mimeType = response.headers.get("content-type")?.split(";")[0];
  assert(["image/jpeg", "image/png", "image/webp"].includes(mimeType), "The local upload fixture must be a supported image.");
  const buffer = Buffer.from(await response.arrayBuffer());
  assert(buffer.length > 0, "The local upload fixture must not be empty.");
  return { products, photo: { name: `browser-smoke-${photo.filename}`, mimeType, buffer } };
}

async function openTryon(page, slug) {
  if (await page.locator(".modal-overlay").count()) await page.getByRole("button", { name: "Close product", exact: true }).click();
  await page.locator(`#shop-grid [data-detail-tab="tryon"][data-open=${JSON.stringify(slug)}]`).click();
  await page.locator("#upload-zone").waitFor({ state: "visible" });
  assert(await page.locator("#reels-panel").isHidden(), "The Reel panel must be hidden during try-on.");
  await page.locator("#upload-zone").scrollIntoViewIfNeeded();
}

async function expectPhotoPreview(page) {
  await page.waitForFunction(() => {
    const image = document.querySelector("#upload-zone img");
    return image && image.complete && image.naturalWidth > 0 && image.getClientRects().length;
  }, null, { timeout: actionTimeout });
  assert(await page.locator("#upload-zone img").isVisible(), "Selecting a photo must show a local preview.");
  assert(await page.locator("#generate-tryon").isDisabled(), "Uploading alone must not permit generation without consent.");
}

async function choosePhoto(page, photo, keyboard = false) {
  if (keyboard) await page.locator("#upload-zone").focus();
  // Clicking the visible control must actually open the native picker.
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser", { timeout: actionTimeout }),
    keyboard ? page.keyboard.press("Enter") : page.getByText("Choose your photo", { exact: true }).click(),
  ]);
  assert.equal(chooser.isMultiple(), false, "The person photo picker must accept one photo.");
  await chooser.setFiles(photo);
  await expectPhotoPreview(page);
}

async function dispatchImage(page, photo, type) {
  const target = type === "paste" ? ".modal-overlay" : "#upload-zone";
  await page.locator(target).evaluate((element, payload) => {
    const bytes = Uint8Array.from(atob(payload.base64), (character) => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], payload.name, { type: payload.mimeType }));
    const event = payload.type === "paste"
      ? new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer })
      : new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer });
    element.dispatchEvent(event);
  }, { type, name: photo.name, mimeType: photo.mimeType, base64: photo.buffer.toString("base64") });
}

async function checkUploads(page, products, photo) {
  const slug = products[0].slug || products[0].id;
  await openTryon(page, slug);
  assert(await page.locator("#person-photo").isVisible(), "The native file input must remain visible and usable.");
  assert.equal(await page.locator("#person-photo").getAttribute("type"), "file");
  await choosePhoto(page, photo);

  await openTryon(page, slug);
  await choosePhoto(page, photo, true);

  await openTryon(page, slug);
  await dispatchImage(page, photo, "drop");
  await expectPhotoPreview(page);

  await openTryon(page, slug);
  await dispatchImage(page, photo, "paste");
  await expectPhotoPreview(page);

  // A misleading MIME type must not turn corrupt bytes into an accepted photo.
  await dispatchImage(page, { name: "corrupt-photo.png", mimeType: "image/png", buffer: Buffer.from("this is not a PNG image") }, "drop");
  await page.waitForFunction(() => /unable|could not|cannot|valid|read|decode|image/i.test(document.querySelector("#tryon-message")?.textContent || ""), null, { timeout: actionTimeout });
  assert(await page.locator("#generate-tryon").isDisabled(), "A corrupt image must not enable generation.");
  assert.equal(await page.locator("#upload-zone img").count(), 0, "A corrupt replacement must clear the old preview.");
  const photoError = (await page.locator("#tryon-message").textContent()).trim();

  await choosePhoto(page, photo);
  assert.notEqual((await page.locator("#tryon-message").textContent()).trim(), photoError, "A valid replacement must clear the previous photo error.");
  await page.getByRole("button", { name: "Close product", exact: true }).click();
  return ["native picker", "keyboard picker", "drop", "paste", "corrupt image rejection", "error recovery"];
}

async function checkVideo(page, video) {
  const playButton = page.locator("#reels-panel .reel-play");
  assert(await video.evaluate((element) => element.paused), "A newly selected Reel must wait for the Play button.");
  await video.evaluate((element) => { element.muted = true; });
  await playButton.click();
  await page.waitForFunction(() => {
    const element = document.querySelector("#reels-panel video");
    if (element?.error) throw new Error(`Local video failed: MediaError ${element.error.code}`);
    return element && !element.paused && element.currentTime > Math.min(0.05, element.duration / 4) && element.videoWidth > 0 && element.videoHeight > 0;
  }, null, { timeout: actionTimeout });
  assert.match(await playButton.innerText(), /Pause Reel/, "The visible Play button must update after playback starts.");
  await playButton.click();
  await page.waitForFunction(() => document.querySelector("#reels-panel video")?.paused, null, { timeout: actionTimeout });
  await page.waitForFunction(() => document.querySelector("#reels-panel .reel-play")?.textContent.includes("Play Reel"), null, { timeout: actionTimeout });
  assert.match(await playButton.innerText(), /Play Reel/, "The visible Pause button must stop the Reel.");
  assert.equal((await page.locator("#reels-panel .reel-playback-message").innerText()).trim(), "", "Native playback must not show a playback failure.");
  return video.evaluate(async (element) => {
    const waitFor = (predicate, events, timeout, description) => new Promise((resolve, reject) => {
      if (predicate()) return resolve();
      const cleanup = () => { clearTimeout(timer); for (const event of events) element.removeEventListener(event, check); element.removeEventListener("error", failed); };
      const check = () => { if (predicate()) { cleanup(); resolve(); } };
      const failed = () => { cleanup(); reject(new Error(`Local video failed: MediaError ${element.error?.code || "unknown"}`)); };
      const timer = setTimeout(() => { cleanup(); reject(new Error(`Timed out waiting for local video ${description}.`)); }, timeout);
      for (const event of events) element.addEventListener(event, check);
      element.addEventListener("error", failed);
      if (element.error) failed();
    });
    await waitFor(() => element.readyState >= 1, ["loadedmetadata", "durationchange"], 10_000, "metadata");
    if (!(Number.isFinite(element.duration) && element.duration > 0 && element.videoWidth > 0 && element.videoHeight > 0)) throw new Error("Local video metadata has no playable duration or picture.");
    const seekTarget = element.duration / 2;
    element.currentTime = seekTarget;
    await waitFor(() => !element.seeking && Math.abs(element.currentTime - seekTarget) < 0.15, ["seeked", "timeupdate"], 10_000, "seeking");
    if (element.error) throw new Error(`Local video failed after seeking: MediaError ${element.error.code}`);
    return { duration: Math.round(element.duration * 100) / 100, width: element.videoWidth, height: element.videoHeight, seek: Math.round(element.currentTime * 100) / 100 };
  });
}

async function checkReels(page, products) {
  const checked = [];
  for (const item of products) {
    const entries = (item.media || []).filter((entry) => reelKinds.has(entry.kind));
    if (!entries.length) continue;
    const slug = item.slug || item.id;
    await page.locator(`#shop-grid .cover-button[data-open=${JSON.stringify(slug)}]`).click();
    await page.locator("#reels-panel").waitFor({ state: "visible" });
    assert(await page.locator("#tryon-panel").isHidden(), "Try-on must stay hidden while viewing a Reel.");
    if (entries.length > 1) assert.equal(await page.locator("#reels-panel [data-reel]").count(), entries.length, "Every matching Reel must have a selector.");
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      if (entries.length > 1) await page.locator(`#reels-panel [data-reel="${index}"]`).click();
      const video = page.locator("#reels-panel video");
      if (localReel(entry)) {
        await video.waitFor({ state: "visible" });
        assert.equal(new URL(await video.getAttribute("src"), catalogueUrl).pathname, `/media/${encodeURIComponent(batchId)}/${encodeURIComponent(entry.filename)}`, "The selected Reel must play its original local video.");
        assert(await video.evaluate((element) => element.controls && element.playsInline), "The native video must expose controls and inline playback.");
        checked.push({ slug, reel: index + 1, playback: await checkVideo(page, video) });
      } else {
        assert.equal(await video.count(), 0, "A Reel without a local file must not pretend to have a native player.");
        const panelText = (await page.locator("#reels-panel").innerText()).replace(/\s+/g, " ").trim();
        assert(/not available|not imported|unavailable|could not|cannot|Instagram player|open (?:the )?original/i.test(panelText), `Missing local video needs an honest fallback: ${panelText}`);
        assert(!/plays here|plays (?:here|inside|in.page)|ready to play/i.test(panelText), "A missing local video must not claim in-page playback.");
        checked.push({ slug, reel: index + 1, playback: "local video unavailable; fallback shown" });
      }
    }
    await page.getByRole("button", { name: "Close product", exact: true }).click();
  }
  return checked;
}

async function runViewport(browser, fixtures, name, options) {
  const context = await browser.newContext(options);
  const unexpectedMutations = [];
  const pageErrors = [];
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!["GET", "HEAD"].includes(request.method())) {
      unexpectedMutations.push(`${request.method()} ${url.pathname}`);
      return route.abort("blockedbyclient");
    }
    // Fonts and external Instagram embeds are unnecessary for this local check.
    if (["http:", "https:"].includes(url.protocol) && url.origin !== catalogueUrl.origin) return route.abort("blockedbyclient");
    return route.continue();
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(actionTimeout);
    page.setDefaultNavigationTimeout(20_000);
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(catalogueUrl.href, { waitUntil: "domcontentloaded" });
    // The URL view is applied after configuration has loaded; do not race it.
    await page.locator("#studio-view").waitFor({ state: "hidden" });
    await page.locator("#shop-grid .product-card").first().waitFor({ state: "visible" });
    const uploads = await checkUploads(page, fixtures.products, fixtures.photo);
    const reels = await checkReels(page, fixtures.products);
    assert.deepEqual(unexpectedMutations, [], `Browser smoke must never submit /api/tryon or mutate local data: ${unexpectedMutations.join(", ")}`);
    assert.deepEqual(pageErrors, [], "The browser must not report an uncaught application error.");
    console.log(JSON.stringify({ viewport: name, uploads, reels, generationRequests: 0 }));
  } finally {
    await context.close();
    assert.deepEqual(unexpectedMutations, [], `Blocked unexpected mutation: ${unexpectedMutations.join(", ")}`);
  }
}

let browser;
try {
  const fixtures = await getFixtures();
  const { chromium } = await import(playwrightModule);
  browser = await chromium.launch({ executablePath: chromeExecutable, headless: true });
  await runViewport(browser, fixtures, "desktop", { viewport: { width: 1440, height: 1000 } });
  await runViewport(browser, fixtures, "mobile", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  console.log("Browser smoke passed. Native upload, local preview and every available Reel were checked; no preview generation was submitted.");
} catch (error) {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
} finally {
  await browser?.close();
}
