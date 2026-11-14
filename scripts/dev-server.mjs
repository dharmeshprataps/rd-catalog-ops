#!/usr/bin/env node

import { createServer } from "node:http";
import { readFile, readdir, writeFile, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { createPipelineService } from "./lib/pipeline.mjs";
import { createTryonService } from "./lib/tryon.mjs";
import { canonicalInstagramUrl } from "./lib/instagram.mjs";

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".mp4": "video/mp4" };
const REQUIRED_FACTS = ["price", "size", "fabric", "work", "availability"];
const ID = /^[a-z0-9][a-z0-9_-]{0,159}$/i;
function problem(message, statusCode = 400) { return Object.assign(new Error(message), { statusCode }); }
function checkedId(value) { if (!ID.test(value || "")) throw problem("Invalid record identifier."); return value; }
function json(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body) + "\n");
}
async function readBody(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers["content-type"] || "")) throw problem("Send JSON content.", 415);
  const chunks = []; let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 12 * 1024 * 1024) throw problem("The request is too large. Use a photo under 8 MB.", 413);
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw problem("Expected a JSON object.");
    return value;
  } catch { throw problem("Invalid JSON request."); }
}
export function validReel(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ["instagram.com", "www.instagram.com"].includes(url.hostname) && !url.username && !url.password && !url.port && /^\/(reel|p|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname);
  } catch { return false; }
}
export function patchItem(item, patch) {
  if (patch.title !== undefined) {
    const title = String(patch.title).trim();
    if (!title || title.length > 180) throw problem("A product title must contain 1–180 characters.");
    item.title = title;
  }
  for (const [key, value] of Object.entries(patch.facts || {})) {
    if (!Object.hasOwn(item.facts, key)) continue;
    const text = String(value ?? "").trim();
    if (text.length > 2000) throw problem("A product fact is too long.");
    item.facts[key] = text ? { value: text, status: "seller-confirmed", evidence: "Confirmed by seller in operator console." } : { value: null, status: "unknown", evidence: "Requires seller confirmation." };
  }
  if (patch.reelUrl !== undefined) {
    const url = String(patch.reelUrl).trim();
    if (url && !validReel(url)) throw problem("Use an original https://www.instagram.com/reel/... URL.");
    const reels = item.media.filter((media) => media.kind === "instagram-reel");
    item.media = item.media.filter((media) => media.kind !== "instagram-reel");
    const canonicalUrl = canonicalInstagramUrl(url);
    // Local media and source matching only belong to their original Reel.
    const sameSource = url ? reels.find((media) => canonicalInstagramUrl(media.url) === canonicalUrl) : null;
    if (url) item.media.push({ ...sameSource, kind: "instagram-reel", url, approval: patch.reelConfirmed ? "seller-confirmed" : "pending", role: sameSource?.role || "product-video" });
    item.media.push(...reels.slice(1).filter((media) => canonicalInstagramUrl(media.url) !== canonicalUrl));
  }
  if (patch.reelConfirmed !== undefined) {
    const reel = item.media.find((media) => media.kind === "instagram-reel");
    if (reel) reel.approval = patch.reelConfirmed ? "seller-confirmed" : "pending";
  }
  const complete = REQUIRED_FACTS.every((key) => item.facts[key]?.status === "seller-confirmed" && item.facts[key].value);
  if (patch.approveForPublish && !complete) throw problem("Confirm price, size, fabric, work and availability before approval.");
  if (patch.approveForPublish) item.state = "approved-for-publish";
  if (!complete && item.state === "approved-for-publish") item.state = "needs-seller-review";
  item.audit ||= [];
  item.audit.push({ at: new Date().toISOString(), action: "operator-console-updated", actor: "operator" });
}
export async function loadLocalSettings(root) {
  const settings = { ...process.env };
  const load = async (filename) => {
    try {
      const content = await readFile(filename, "utf8");
      for (const line of content.split(/\r?\n/)) {
        const match = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (!match) continue;
        let value = match[2];
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
        else value = value.replace(/\s+#.*$/, "");
        if (!settings[match[1]]) settings[match[1]] = value;
      }
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  };
  await load(path.join(root, ".env"));
  await load(path.join(root, ".env.local"));
  return settings;
}
export async function createCatalogServer({ root = process.cwd(), pipeline: injectedPipeline, tryon: injectedTryon } = {}) {
  const appRoot = path.join(root, "app");
  const batchesRoot = path.join(root, "workspace", "batches");
  await mkdir(batchesRoot, { recursive: true });
  const settings = await loadLocalSettings(root);
  const batchFile = (id) => path.join(batchesRoot, checkedId(id), "batch.json");
  const getBatch = async (id) => JSON.parse(await readFile(batchFile(id), "utf8"));
  const pipeline = injectedPipeline || createPipelineService({ root, codexBin: settings.CODEX_BIN, runtimeRoot: settings.INSTAGRAM_RUNTIME_ROOT });
  const tryon = injectedTryon || createTryonService({ root, getBatch, codexBin: settings.CODEX_BIN });
  const sweep = () => tryon.cleanup?.().catch(() => {});
  sweep();
  const sweepTimer = setInterval(sweep, 60_000);
  sweepTimer.unref();
  const pendingWrites = new Map();
  const updateBatch = (id, mutate) => {
    const task = (pendingWrites.get(id) || Promise.resolve()).catch(() => {}).then(async () => {
      const batch = await getBatch(id); const result = mutate(batch);
      const file = batchFile(id); const temporary = file + ".tmp";
      await writeFile(temporary, JSON.stringify(batch, null, 2) + "\n", { mode: 0o600 });
      await rename(temporary, file); return result;
    });
    pendingWrites.set(id, task);
    task.finally(() => { if (pendingWrites.get(id) === task) pendingWrites.delete(id); }).catch(() => {});
    return task;
  };
  async function sendFile(request, response, file, privateFile = false) {
    const content = await readFile(file);
    const headers = { "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "cache-control": privateFile ? "no-store" : "no-cache" };
    if (file.endsWith(".mp4")) {
      headers["accept-ranges"] = "bytes";
      if (request.headers.range) {
        const match = request.headers.range.match(/^bytes=(\d+)-(\d*)$/);
        if (!match) { response.writeHead(416, { "content-range": "bytes */" + content.length }); return response.end(); }
        const start = Number(match[1]), end = Math.min(match[2] ? Number(match[2]) : content.length - 1, content.length - 1);
        if (start > end) { response.writeHead(416, { "content-range": "bytes */" + content.length }); return response.end(); }
        response.writeHead(206, { ...headers, "content-range": "bytes " + start + "-" + end + "/" + content.length, "content-length": end - start + 1 });
        return response.end(content.subarray(start, end + 1));
      }
    }
    response.writeHead(200, { ...headers, "content-length": content.length }); response.end(content);
  }
  const server = createServer(async (request, response) => {
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("referrer-policy", "same-origin");
    response.setHeader("x-frame-options", "SAMEORIGIN");
    try {
      const host = request.headers.host || "";
      if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)) throw problem("This catalogue runs on localhost.", 403);
      const url = new URL(request.url, "http://" + host);
      if (request.headers.origin && request.headers.origin !== url.origin) throw problem("Cross-site requests are not allowed.", 403);
      const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      if (request.method === "GET" && url.pathname === "/api/health") return json(response, 200, { status: "ok", version: "0.2.0", localOnly: true });
      if (request.method === "GET" && url.pathname === "/api/pipeline") return json(response, 200, { jobs: await pipeline.listJobs(), capabilities: { ...(await pipeline.capabilities()), tryon: await tryon.config() } });
      if (request.method === "POST" && url.pathname === "/api/pipeline/run") return json(response, 202, await pipeline.startRun(await readBody(request)));
      if (request.method === "POST" && url.pathname === "/api/pipeline/import") return json(response, 202, await pipeline.startImport(await readBody(request)));
      if (request.method === "POST" && url.pathname === "/api/pipeline/analyze") return json(response, 202, await pipeline.startAnalyze(await readBody(request)));
      if (request.method === "GET" && segments[0] === "api" && segments[1] === "jobs" && segments.length === 3) return json(response, 200, await pipeline.getJob(checkedId(segments[2])));
      if (request.method === "GET" && url.pathname === "/api/tryon/config") return json(response, 200, await tryon.config());
      if (request.method === "POST" && url.pathname === "/api/tryon") return json(response, 202, await tryon.create(await readBody(request)));
      if (segments[0] === "api" && segments[1] === "tryon" && segments.length === 3) {
        if (request.method === "GET") return json(response, 200, await tryon.get(checkedId(segments[2])));
        if (request.method === "DELETE") return json(response, 200, await tryon.remove(checkedId(segments[2])));
      }
      if (request.method === "GET" && segments[0] === "tryon-media" && segments.length === 3 && segments[2] === "result.png") {
        const output = await tryon.media(checkedId(segments[1]));
        response.writeHead(200, { "content-type": output.contentType, "cache-control": "no-store", "content-length": output.data.length });
        return response.end(output.data);
      }
      if (request.method === "GET" && url.pathname === "/api/batches") {
        const entries = await readdir(batchesRoot, { withFileTypes: true });
        const batches = (await Promise.all(entries.filter((entry) => entry.isDirectory() && ID.test(entry.name)).map(async (entry) => {
          try {
            const batch = await getBatch(entry.name);
            return { id: batch.id, collection: batch.collection, seller: batch.seller, status: batch.status, createdAt: batch.createdAt, itemCount: batch.items.length, sourceCount: batch.sourcePosts?.length ?? batch.items.length, excludedCount: batch.excludedPosts?.length ?? 0, analysis: batch.analysis };
          } catch { return null; }
        }))).filter(Boolean).sort((a, b) => (b.createdAt || b.id).localeCompare(a.createdAt || a.id));
        return json(response, 200, batches);
      }
      if (segments[0] === "api" && segments[1] === "batches" && segments[2]) {
        const id = checkedId(segments[2]);
        if (request.method === "GET" && segments.length === 3) return json(response, 200, await getBatch(id));
        if (request.method === "PATCH" && segments.length === 5 && segments[3] === "items") {
          const jobs = await pipeline.listJobs();
          if (jobs.some((job) => job.batchId === id && ["queued", "running"].includes(job.status))) throw problem("This collection is being processed. Save your review once processing finishes.", 409);
          const patch = await readBody(request);
          const item = await updateBatch(id, (batch) => {
            const match = batch.items.find((candidate) => candidate.slug === segments[4]);
            if (!match) throw problem("Product not found.", 404);
            patchItem(match, patch); return match;
          });
          return json(response, 200, item);
        }
      }
      if (request.method === "GET" && segments[0] === "media" && segments.length === 3) {
        const id = checkedId(segments[1]), filename = segments[2];
        if (!/^[a-z0-9][a-z0-9._-]{0,220}$/i.test(filename)) throw problem("Invalid media path.");
        return await sendFile(request, response, path.join(batchesRoot, id, "media", filename), true);
      }
      if (request.method === "GET") {
        const requested = url.pathname === "/" || url.pathname === "/catalogue" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
        const file = path.resolve(appRoot, requested);
        if (!file.startsWith(appRoot + path.sep)) throw problem("Invalid page path.");
        return await sendFile(request, response, file);
      }
      return json(response, 404, { error: "Not found." });
    } catch (error) {
      if (response.headersSent) return response.end();
      return json(response, error.statusCode || (error.code === "ENOENT" ? 404 : 400), { error: error.code === "ENOENT" ? "Record or media not found." : error.message || "Request failed." });
    }
  });
  server.requestTimeout = 120_000;
  server.on("close", () => clearInterval(sweepTimer));
  server.shutdown = async () => {
    clearInterval(sweepTimer);
    await pipeline.shutdown?.();
    await new Promise((resolve) => server.close(resolve));
  };
  return server;
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const server = await createCatalogServer();
  const port = Number(process.env.PORT || 4173);
  server.listen(port, "127.0.0.1", () => console.log("RD catalogue pipeline: http://127.0.0.1:" + port));
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(0), 8_000).unref();
    server.shutdown().finally(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
