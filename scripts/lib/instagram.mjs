import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const VIDEO_CHECK_VERSION = "ffprobe-frames-v1";

export const DEFAULT_INSTAGRAM_RUNTIME = path.join(os.homedir(), "Library", "Application Support", "InstagramMediaQueue");
export const MAX_POSTS = 100;

export function profileHandle(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Use a complete instagram.com profile URL."); }
  const parts = url.pathname.split("/").filter(Boolean);
  if (url.protocol !== "https:" || url.hostname.replace(/^www\./, "") !== "instagram.com" || url.port || url.username || url.password || parts.length !== 1 || !/^[a-zA-Z0-9._]{1,30}$/.test(parts[0]) || ["p", "reel", "reels", "tv", "accounts", "explore", "direct"].includes(parts[0].toLowerCase())) throw new Error("Use a valid Instagram profile URL, not a post or Reel URL.");
  return parts[0].toLowerCase();
}

export function canonicalInstagramUrl(value) {
  try {
    const url = new URL(value, "https://www.instagram.com");
    if (url.protocol !== "https:" || url.hostname.replace(/^www\./, "") !== "instagram.com" || url.port || url.username || url.password) return null;
    // Instagram profile cards can prefix the handle before /reel/ or /p/.
    const match = url.pathname.match(/^(?:\/[A-Za-z0-9._]{1,30})?\/(p|reel|tv)\/([A-Za-z0-9_-]+)\/?$/);
    return match ? `https://www.instagram.com/${match[1]}/${match[2]}/` : null;
  } catch { return null; }
}

export function validBatchId(value) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,100}$/.test(value || "")) throw new Error("Invalid batch id.");
  return value;
}

export async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT" && fallback !== undefined) return fallback; throw error; }
}

export async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, file);
}

function checkAbort(signal) {
  if (signal?.aborted) throw new Error("Instagram import stopped. Saved source posts can be resumed.");
}

function mediaUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return /(^|\.)(cdninstagram\.com|fbcdn\.net|instagram\.com)$/.test(url.hostname) ? url : null;
  } catch { return null; }
}

/** CDN byte selections are transport ranges, not the complete playable asset. */
export function fullInstagramVideoUrl(value) {
  const url = mediaUrl(value);
  if (!url) return null;
  url.searchParams.delete("bytestart");
  url.searchParams.delete("byteend");
  return url.href;
}

/** Only actual decodable video earns a native-playback label, never MP4 stubs. */
export async function validateLocalVideo(file, { probe = execFileAsync } = {}) {
  const { stdout, stderr } = await probe(process.env.FFPROBE_BIN || "ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=codec_type,width,height,duration,nb_read_frames:format=duration,size", "-of", "json", file], { timeout: 30_000, maxBuffer: 1024 * 1024 });
  if (stderr?.trim()) throw new Error("The downloaded MP4 is incomplete or contains decoding errors.");
  let metadata;
  try { metadata = JSON.parse(stdout); } catch { throw new Error("The downloaded MP4 could not be verified."); }
  const stream = metadata.streams?.find((entry) => entry.codec_type === "video");
  const durationSeconds = Number(stream?.duration || metadata.format?.duration), frameCount = Number(stream?.nb_read_frames), bytes = Number(metadata.format?.size);
  if (!stream || Number(stream.width) < 64 || Number(stream.height) < 64 || !Number.isFinite(durationSeconds) || durationSeconds < 0.5 || !Number.isFinite(frameCount) || frameCount < 6 || !Number.isFinite(bytes) || bytes < 4096) throw new Error("Instagram exposed a partial MP4 or initialization fragment rather than a complete playable video.");
  return { verified: true, verification: VIDEO_CHECK_VERSION, durationSeconds, frameCount, width: Number(stream.width), height: Number(stream.height), bytes, verifiedAt: new Date().toISOString() };
}

export function verifiedVideo(video) {
  return video?.verified === true && video.verification === VIDEO_CHECK_VERSION && video.frameCount >= 6 && video.durationSeconds >= 0.5;
}

function refreshReelPlayback(record, post) {
  for (const item of record.items || []) for (const media of item.media || []) {
    if (media.kind !== "instagram-reel" || !(media.sourcePostId === post.id || canonicalInstagramUrl(media.url) === post.url)) continue;
    delete media.filename;
    media.playback = "instagram-embed";
    if (verifiedVideo(post.video)) { media.filename = post.video.filename; media.playback = "local-video"; }
  }
}

export async function downloadAsset(urlValue, { file, maxBytes, signal, expectedType, fetcher = fetch }) {
  let url = mediaUrl(urlValue);
  if (!url) throw new Error("Instagram did not expose a supported media URL.");
  let response;
  for (let redirects = 0; redirects < 4; redirects += 1) {
    response = await fetcher(url, { signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]), redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      url = mediaUrl(new URL(response.headers.get("location"), url).href);
      if (!url) throw new Error("Media redirect left Instagram's media hosts.");
      continue;
    }
    break;
  }
  if (!response?.ok) throw new Error(`Media download failed (${response?.status || "network"}).`);
  if (expectedType === "video/") {
    const range = response.headers.get("content-range");
    if (range) {
      const match = range.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
      if (!match || Number(match[1]) !== 0 || Number(match[2]) + 1 !== Number(match[3])) { await response.body?.cancel(); throw new Error("Instagram returned a byte fragment rather than a complete video."); }
    }
  }
  if (!(response.headers.get("content-type") || "").startsWith(expectedType)) {
    await response.body?.cancel(); throw new Error("Media response had an unexpected content type.");
  }
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel(); throw new Error("Media exceeds the configured download size limit.");
  }
  const buffers = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) { await response.body.cancel().catch(() => {}); throw new Error("Media exceeds the configured download size limit."); }
    buffers.push(chunk);
  }
  if (!size) throw new Error("Instagram returned empty media.");
  const content = Buffer.concat(buffers);
  await writeFile(file, content, { mode: 0o600 });
  return { bytes: size, sha256: createHash("sha256").update(content).digest("hex") };
}

async function assertAccessible(page) {
  const body = (await page.locator("body").innerText().catch(() => "")).slice(0, 12_000);
  const pathname = new URL(page.url()).pathname;
  if (/\/(challenge|checkpoint|accounts\/login|accounts\/suspended)\//.test(pathname) || /confirm (it.s you|your identity)|unusual activity|automated behavior|try again later|please wait a few minutes|we restrict certain activity|challenge_required/i.test(body)) throw new Error("Instagram access is blocked or requires a login/challenge. Open the existing Instagram session yourself, resolve it normally, then resume. No bypass was attempted.");
  if (/this account is private|sorry, this page isn.t available|page isn.t available|content isn.t available/i.test(body)) throw new Error("This Instagram profile or post is private or unavailable.");
}

function sourcePost(permalink, order) {
  const parts = new URL(permalink).pathname.split("/").filter(Boolean);
  return { id: `ig-${parts[1]}`, shortcode: parts[1], url: permalink, kind: parts[0] === "reel" ? "reel" : "post", order, status: "pending", caption: "", publishedAt: null, images: [], video: null };
}

const unknown = () => ({ value: null, status: "unknown", evidence: "Requires seller confirmation." });
export function pendingItem(post, handle) {
  const filename = post.images[0]?.filename;
  return {
    id: post.id, slug: `${handle}-${post.shortcode}`.toLowerCase(), title: `Unreviewed garment ${post.order + 1}`,
    state: "needs-analysis", source: { filename, sourcePostIds: [post.id], importedAt: post.capturedAt },
    media: [...post.images.map((image) => ({ kind: "source-photo", ...image, sourcePostId: post.id, approval: "pending" })), ...(post.kind === "reel" ? [{ kind: "instagram-reel", url: post.url, sourcePostId: post.id, approval: "pending", ...(verifiedVideo(post.video) ? { filename: post.video.filename, playback: "local-video" } : { playback: "instagram-embed" }) }] : [])],
    facts: { colour: unknown(), silhouette: unknown(), visibleDesign: unknown(), price: unknown(), size: unknown(), fabric: unknown(), work: unknown(), availability: unknown(), delivery: unknown() },
    notes: ["Imported source post; AI visual analysis and product matching are pending."],
    audit: [{ at: new Date().toISOString(), action: "instagram-imported", actor: "instagram-importer" }]
  };
}

/** Profile display order includes pinned posts; this is never engagement ranking. */
export async function importInstagramProfile({ root, profileUrl, limit = 100, batchId, runtimeRoot = DEFAULT_INSTAGRAM_RUNTIME, onProgress = () => {}, signal, downloadReels = true, maxCarouselImages = 4, playwrightModule, videoValidator = validateLocalVideo, assetDownloader = downloadAsset } = {}) {
  const handle = profileHandle(profileUrl);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_POSTS) throw new Error("Post limit must be an integer between 1 and 100.");
  batchId = validBatchId(batchId || `${handle}-${new Date().toISOString().slice(0, 10)}`);
  const directory = path.join(root, "workspace", "batches", batchId);
  const mediaDirectory = path.join(directory, "media");
  const file = path.join(directory, "batch.json");
  await mkdir(mediaDirectory, { recursive: true });
  const record = await readJson(file, { id: batchId, createdAt: new Date().toISOString(), seller: { name: handle, handle, whatsappNumber: "" }, collection: { name: `${handle} collection`, description: "Garments collected from the seller's Instagram profile." }, status: "importing", items: [], sourcePosts: [], excludedPosts: [], analysis: { status: "pending" } });
  if (record.seller.handle?.toLowerCase() !== handle) throw new Error("This batch belongs to a different Instagram profile.");
  record.sourcePosts ||= [];
  record.import = { ...record.import, profileUrl: `https://www.instagram.com/${handle}/`, requestedLimit: limit, order: "profile-display-order", ranking: "Instagram profile order, including pinned posts; not engagement-ranked", status: "running", startedAt: new Date().toISOString() };
  await writeJson(file, record);
  const playwright = playwrightModule || await import(pathToFileURL(path.join(runtimeRoot, "node_modules", "playwright", "index.mjs")).href).catch(() => { throw new Error("The existing Instagram browser runtime is not installed. Configure InstagramMediaQueue before importing."); });
  checkAbort(signal);
  const context = await playwright.chromium.launchPersistentContext(path.join(runtimeRoot, "instagram-browser-profile"), { executablePath: process.env.INSTAGRAM_CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false, viewport: { width: 1280, height: 1100 }, timeout: 60_000 }).catch(() => { throw new Error("Cannot open the local Instagram session. Close any other importer or login helper using that session, then retry."); });
  const closeOnAbort = () => { context.close().catch(() => {}); };
  signal?.addEventListener("abort", closeOnAbort, { once: true });
  if (signal?.aborted) closeOnAbort();
  try {
    const page = context.pages()[0] || await context.newPage();
    await page.goto(`https://www.instagram.com/${handle}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(2000);
    await assertAccessible(page);
    const posts = new Map(record.sourcePosts.map((post) => [post.id, post]));
    let stagnant = 0;
    for (let scroll = 0; scroll < 120 && posts.size < limit && stagnant < 8; scroll += 1) {
      checkAbort(signal);
      const before = posts.size;
      const hrefs = await page.locator('a[href*="/p/"], a[href*="/reel/"], a[href*="/tv/"]').evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute("href")));
      if (!hrefs.length && scroll === 0) hrefs.push(...[...(await page.content()).matchAll(/\/(?:p|reel|tv)\/[A-Za-z0-9_-]+\//g)].map((match) => match[0]));
      for (const href of hrefs) {
        const url = canonicalInstagramUrl(href);
        if (!url || posts.size >= limit) continue;
        const post = sourcePost(url, posts.size);
        if (!posts.has(post.id)) posts.set(post.id, post);
      }
      record.sourcePosts = [...posts.values()];
      await writeJson(file, record);
      await onProgress({ phase: "discovering", completed: posts.size, total: limit, message: `Discovered ${posts.size} of up to ${limit} profile posts.` });
      stagnant = posts.size === before ? stagnant + 1 : 0;
      if (posts.size < limit) { await page.evaluate(() => window.scrollBy(0, window.innerHeight * 1.6)); await page.waitForTimeout(1400); await assertAccessible(page); }
    }
    if (!posts.size) throw new Error("No public posts were available in the Instagram session. The profile may be unavailable or its page layout changed.");
    const selected = [...posts.values()].slice(0, limit);
    let completed = selected.filter((post) => post.status === "captured").length;
    for (const post of selected) {
      checkAbort(signal);
      const wasCaptured = post.status === "captured";
      let repairVideoOnly = false;
      if (wasCaptured) {
        if (post.kind !== "reel" || !downloadReels) continue;
        if (post.video) {
          try {
            const verification = await videoValidator(path.join(mediaDirectory, post.video.filename));
            Object.assign(post.video, verification);
            post.videoCheckVersion = VIDEO_CHECK_VERSION;
            refreshReelPlayback(record, post);
            await writeJson(file, record);
            continue;
          } catch (error) {
            post.rejectedVideo = { filename: post.video.filename, bytes: post.video.bytes, reason: error.message.slice(0, 300) };
            post.video = null;
            refreshReelPlayback(record, post);
            await writeJson(file, record);
          }
        }
        // A previous failed check is not a playable asset. An explicit resume
        // must retry it because Instagram can expose a complete rendition later.
        repairVideoOnly = true;
      }
      await onProgress({ phase: "capturing", completed, total: selected.length, message: `Collecting source post ${post.order + 1} of ${selected.length}.` });
      let visibleVideoUrl = null;
      const observeResponse = (response) => { if ((response.headers()["content-type"] || "").startsWith("video/mp4") && mediaUrl(response.url())) visibleVideoUrl ||= response.url(); };
      page.on("response", observeResponse);
      try {
        await page.goto(post.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await page.waitForTimeout(1500);
        await assertAccessible(page);
        const details = await page.evaluate(() => {
          const article = document.querySelector("article") || document.querySelector("main") || document.body;
          return { caption: (article.querySelector("h1")?.textContent || document.querySelector('meta[property="og:description"]')?.content || "").slice(0, 15000), publishedAt: article.querySelector("time")?.getAttribute("datetime") || null, video: article.querySelector("video")?.currentSrc || article.querySelector("video")?.src || document.querySelector('meta[property="og:video"]')?.content || null };
        });
        post.caption = details.caption;
        post.publishedAt = details.publishedAt;
        const imageUrls = new Set();
        const imageHashes = new Set(post.images.map((image) => image.sha256));
        for (let slide = 0; !repairVideoOnly && slide < Math.min(4, maxCarouselImages); slide += 1) {
          checkAbort(signal);
          const sourceContainer = await page.locator("article").count() ? page.locator("article").first() : page.locator("main").first();
          const image = await sourceContainer.locator("img").evaluateAll((images) => images.map((element) => {
            const bounds = element.getBoundingClientRect();
            const area = Math.max(0, Math.min(bounds.right, innerWidth) - Math.max(bounds.left, 0)) * Math.max(0, Math.min(bounds.bottom, innerHeight) - Math.max(bounds.top, 0));
            return { src: element.currentSrc || element.src, width: element.naturalWidth, height: element.naturalHeight, area };
          }).filter((entry) => entry.width >= 400 && entry.height >= 400 && entry.area >= 15000).sort((a, b) => b.area - a.area)[0]);
          if (image?.src && !imageUrls.has(image.src)) {
            imageUrls.add(image.src);
            const filename = `${post.shortcode}-${String(post.images.length + 1).padStart(2, "0")}.jpg`;
            const metadata = await assetDownloader(image.src, { file: path.join(mediaDirectory, filename), maxBytes: 15 * 1024 * 1024, signal, expectedType: "image/" });
            if (!imageHashes.has(metadata.sha256)) {
              imageHashes.add(metadata.sha256);
              post.images.push({ filename, width: image.width, height: image.height, ...metadata, origin: "instagram-rendered-media", capturedAt: new Date().toISOString() });
            }
          }
          // Never click Instagram's global next-post navigation or recommended posts.
          const next = page.locator("article").first().getByRole("button", { name: "Next", exact: true }).first();
          if (!await next.isVisible().catch(() => false)) break;
          await next.click({ timeout: 3000 }); await page.waitForTimeout(600);
        }
        // Some Reels expose a video but no poster image. Capture visible source frames,
        // retaining timestamps, rather than silently discarding the Reel from analysis.
        if (!repairVideoOnly && post.kind === "reel" && post.images.length < 3) {
          const sourceContainer = await page.locator("article").count() ? page.locator("article").first() : page.locator("main").first();
          const videos = sourceContainer.locator("video");
          const video = videos.first();
          if (await video.isVisible().catch(() => false)) {
            const duration = await video.evaluate((element) => Number.isFinite(element.duration) ? element.duration : 0).catch(() => 0);
            for (const fraction of duration > 2 ? [0.15, 0.5, 0.8] : [0]) {
              checkAbort(signal);
              if (post.images.length >= 4) break;
              const timeSeconds = Math.min(60, duration * fraction);
              if (timeSeconds > 0) {
                await video.evaluate((element, timestamp) => { element.pause(); element.currentTime = timestamp; }, timeSeconds).catch(() => {});
                await page.waitForTimeout(450);
              }
              const data = await video.screenshot({ type: "png", timeout: 5000 });
              const sha256 = createHash("sha256").update(data).digest("hex");
              if (imageHashes.has(sha256)) continue;
              const filename = `${post.shortcode}-frame-${String(post.images.length + 1).padStart(2, "0")}.png`;
              await writeFile(path.join(mediaDirectory, filename), data, { mode: 0o600 });
              imageHashes.add(sha256);
              post.images.push({ filename, sha256, bytes: data.length, origin: "instagram-visible-video-frame", timeSeconds, capturedAt: new Date().toISOString() });
            }
          }
        }
        if (post.kind === "reel" && downloadReels) {
          const videoUrl = fullInstagramVideoUrl(details.video) || fullInstagramVideoUrl(visibleVideoUrl);
          if (videoUrl) {
            try {
              const filename = `${post.shortcode}.mp4`;
              const metadata = await assetDownloader(videoUrl, { file: path.join(mediaDirectory, filename), maxBytes: 80 * 1024 * 1024, signal, expectedType: "video/" });
              const verification = await videoValidator(path.join(mediaDirectory, filename));
              post.video = { filename, ...metadata, ...verification, origin: "instagram-browser-response", sourceUrl: post.url, capturedAt: new Date().toISOString() };
              delete post.videoWarning;
            } catch (error) { post.video = null; post.videoWarning = error.message.slice(0, 300); }
          } else post.videoWarning = "Instagram exposed no downloadable video in this session. Original Reel embed remains available.";
          post.videoCheckVersion = VIDEO_CHECK_VERSION;
          post.videoCheckedAt = new Date().toISOString();
        }
        if (!post.images.length) throw new Error("No suitable garment source image was visible in this post.");
        post.status = "captured"; post.capturedAt = new Date().toISOString(); delete post.error; completed += wasCaptured ? 0 : 1;
      } catch (error) {
        if (signal?.aborted || /Target (?:page|context|browser).*closed|browser has been closed|browser.*disconnected|Connection closed/i.test(error.message)) throw new Error("Instagram import interrupted. Saved source posts and images can be resumed.");
        if (/blocked|private|unavailable|challenge|signed out/i.test(error.message)) throw error;
        post.status = "capture-failed"; post.error = error.message.slice(0, 500);
      } finally {
        page.off("response", observeResponse);
        refreshReelPlayback(record, post);
        record.sourcePosts = [...posts.values()];
        if (record.analysis?.status !== "complete") record.items = selected.filter((entry) => entry.status === "captured").map((entry) => pendingItem(entry, handle));
        await writeJson(file, record);
      }
    }
    checkAbort(signal);
    record.import.status = "complete"; record.import.completedAt = new Date().toISOString();
    record.import.captured = selected.filter((post) => post.status === "captured").length; record.import.discovered = selected.length;
    record.status = record.analysis?.status === "complete" ? record.status : "needs-analysis";
    await writeJson(file, record);
    const incoming = path.join(root, "workspace", "incoming", `${handle}-${new Date().toISOString().slice(0, 10)}`);
    await writeJson(path.join(incoming, "intake.json"), { seller: record.seller, collection: record.collection, items: selected.filter((post) => post.status === "captured").map((post) => ({ source: path.join(mediaDirectory, post.images[0].filename), slug: `${handle}-${post.shortcode}`.toLowerCase(), title: `Unreviewed ${handle} garment ${post.order + 1}`, ...(post.kind === "reel" ? { reelUrl: post.url, reelApproval: "pending" } : {}), observations: ["Visual analysis pending", "Garment shape requires visual review", "Source imported from Instagram"] })) });
    await onProgress({ phase: "complete", completed: record.import.captured, total: selected.length, message: `Saved ${record.import.captured} source posts. Ready for ChatGPT visual grouping.` });
    return { batchId, handle, imported: record.import.captured, discovered: selected.length, requested: limit, batchFile: file, intakeManifest: path.join(incoming, "intake.json"), mediaDirectory };
  } catch (error) {
    record.import.status = signal?.aborted || /interrupted/i.test(error.message) ? "interrupted" : "blocked"; record.import.error = error.message.slice(0, 500); await writeJson(file, record); throw error;
  } finally { signal?.removeEventListener("abort", closeOnAbort); await context.close(); }
}
