#!/usr/bin/env node

/**
 * Private, read-only Instagram profile intake.
 *
 * Reuses the user's local, authenticated InstagramMediaQueue browser profile
 * without opening a visible browser window. It writes a limited batch of
 * source images plus an unreviewed intake manifest. It does not publish,
 * message, follow, like, or alter the Instagram account.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const DEFAULT_RUNTIME = path.join(process.env.HOME || "/Users/dharmesh", "Library", "Application Support", "InstagramMediaQueue");
const args = process.argv.slice(2);
const value = (flag, fallback = "") => { const index = args.indexOf(flag); return index === -1 ? fallback : args[index + 1] || fallback; };
const profileUrl = value("--profile");
const limit = Math.max(1, Math.min(Number(value("--limit", "12")) || 12, 30));
const runtimeRoot = value("--runtime-root", DEFAULT_RUNTIME);

function profileHandle(url) {
  const parsed = new URL(url);
  if (parsed.hostname.replace(/^www\./, "") !== "instagram.com") throw new Error("Use an instagram.com profile URL.");
  const handle = parsed.pathname.split("/").filter(Boolean)[0];
  if (!/^[a-zA-Z0-9._]+$/.test(handle || "")) throw new Error("Profile URL does not contain a valid handle.");
  return handle.toLowerCase();
}

function canonicalInstagramUrl(value) {
  try {
    const url = new URL(value, "https://www.instagram.com");
    const match = url.pathname.match(/^\/(p|reel|tv)\/([A-Za-z0-9_-]+)\/?/);
    return match ? `https://www.instagram.com/${match[1]}/${match[2]}/` : null;
  } catch { return null; }
}

const handle = profileHandle(profileUrl);
const destination = path.join(ROOT, "workspace", "incoming", `${handle}-${new Date().toISOString().slice(0, 10)}`);
const mediaDir = path.join(destination, "media");
await mkdir(mediaDir, { recursive: true });

const playwright = await import(pathToFileURL(path.join(runtimeRoot, "node_modules", "playwright", "index.mjs")).href);
const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const profileDir = path.join(runtimeRoot, "instagram-browser-profile");
const context = await playwright.chromium.launchPersistentContext(profileDir, {
  executablePath: chromePath,
  headless: true,
  viewport: { width: 1280, height: 1000 },
  args: ["--disable-blink-features=AutomationControlled"]
});

try {
  const page = context.pages()[0] || await context.newPage();
  await page.goto(`https://www.instagram.com/${handle}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForTimeout(2_000);
  const profileText = await page.locator("body").innerText().catch(() => "");
  if (/log in|login|sign up/i.test(profileText.slice(0, 800))) throw new Error("The dedicated Instagram browser session is not signed in. Run the existing login helper once, then retry.");

  const posts = new Set();
  for (let scroll = 0; scroll < 8 && posts.size < limit; scroll += 1) {
    const links = await page.locator('a[href*="/p/"], a[href*="/reel/"], a[href*="/tv/"]').evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute("href")));
    for (const link of links) {
      const canonical = canonicalInstagramUrl(link || "");
      if (canonical) posts.add(canonical);
      if (posts.size >= limit) break;
    }
    await page.evaluate(() => window.scrollBy(0, window.innerHeight * 1.75));
    await page.waitForTimeout(1_200);
  }
  // Instagram sometimes hydrates profile cards without exposing post URLs as
  // normal anchors. This fallback reads only URLs already present in the page.
  if (!posts.size) {
    const markup = await page.content();
    for (const match of markup.matchAll(/\/(?:p|reel|tv)\/[A-Za-z0-9_-]+/g)) {
      const canonical = canonicalInstagramUrl(match[0]);
      if (canonical) posts.add(canonical);
      if (posts.size >= limit) break;
    }
  }
  if (!posts.size) throw new Error("No public post or Reel permalinks were found. The profile may be private, unavailable, or Instagram changed its page markup.");

  const items = [];
  for (const [index, permalink] of [...posts].entries()) {
    await page.goto(permalink, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(1_500);
    const image = await page.locator("img").evaluateAll((images) => images.map((element) => {
      const bounds = element.getBoundingClientRect();
      const visibleWidth = Math.max(0, Math.min(bounds.right, innerWidth) - Math.max(bounds.left, 0));
      const visibleHeight = Math.max(0, Math.min(bounds.bottom, innerHeight) - Math.max(bounds.top, 0));
      return { src: element.currentSrc || element.src, width: element.naturalWidth, height: element.naturalHeight, visibleArea: visibleWidth * visibleHeight };
    }).filter((item) => item.width > 500 && item.height > 500 && item.visibleArea > 10_000).sort((left, right) => right.visibleArea - left.visibleArea)[0]);
    if (!image?.src) continue;
    const response = await context.request.get(image.src, { headers: { Referer: permalink } });
    if (!response.ok()) continue;
    const shortcode = new URL(permalink).pathname.split("/").filter(Boolean).at(-1);
    const filename = `${String(index + 1).padStart(2, "0")}-${shortcode}.jpg`;
    await writeFile(path.join(mediaDir, filename), await response.body());
    const kind = new URL(permalink).pathname.split("/").filter(Boolean)[0];
    items.push({
      source: path.join(mediaDir, filename),
      slug: `${handle}-${shortcode}`,
      title: `Unreviewed ${handle} garment ${index + 1}`,
      ...(kind === "reel" ? { reelUrl: permalink, reelApproval: "pending" } : {}),
      observations: [
        "Imported from the seller's public Instagram content; visual and commercial review pending.",
        "Garment shape requires operator and seller review.",
        "Price, fabric, work, sizing, availability and product-to-Reel matching require seller confirmation."
      ]
    });
  }
  if (!items.length) throw new Error("Posts were found, but no suitable high-resolution source images could be saved.");
  const manifest = {
    seller: { name: handle, handle, whatsappNumber: "" },
    collection: { name: `${handle} — imported private draft`, description: "Private prospecting draft imported from public Instagram media. Not authorised for customer publication until the seller confirms product ownership, factual details and media matching." },
    items
  };
  await writeFile(path.join(destination, "intake.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify({ handle, imported: items.length, intakeManifest: path.join(destination, "intake.json"), mediaDirectory: mediaDir }, null, 2));
} finally {
  await context.close();
}
