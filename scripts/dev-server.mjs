#!/usr/bin/env node

/** Local operator console server. It only reads/writes private workspace batch files. */
import { createServer } from "node:http";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const APP = path.join(ROOT, "app");
const BATCHES = path.join(ROOT, "workspace", "batches");
const PORT = Number(process.env.PORT || 4173);

const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

function json(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(`${JSON.stringify(body, null, 2)}\n`);
}

async function readBody(request) {
  let body = "";
  for await (const chunk of request) body += chunk;
  return body ? JSON.parse(body) : {};
}

function batchFile(batchId) {
  if (!/^[a-z0-9-]+$/i.test(batchId)) throw new Error("Invalid batch id.");
  return path.join(BATCHES, batchId, "batch.json");
}

async function getBatch(batchId) {
  return JSON.parse(await readFile(batchFile(batchId), "utf8"));
}

async function saveBatch(batch) {
  await writeFile(batchFile(batch.id), `${JSON.stringify(batch, null, 2)}\n`);
}

function requiredFactsComplete(item) {
  return ["price", "size", "fabric", "work", "availability"].every((key) => item.facts[key]?.status === "seller-confirmed");
}

function patchItem(item, patch) {
  if (patch.title) item.title = String(patch.title).trim();
  for (const [key, value] of Object.entries(patch.facts || {})) {
    if (!(key in item.facts)) continue;
    const text = String(value ?? "").trim();
    item.facts[key] = text
      ? { value: text, status: "seller-confirmed", evidence: "Confirmed by seller in operator console." }
      : { value: null, status: "unknown", evidence: "Requires seller confirmation." };
  }
  if (patch.reelUrl !== undefined) {
    item.media = item.media.filter((media) => media.kind !== "instagram-reel");
    const url = String(patch.reelUrl).trim();
    if (url) item.media.push({ kind: "instagram-reel", url, approval: patch.reelConfirmed ? "seller-confirmed" : "pending", role: "product-video" });
  }
  if (patch.reelConfirmed !== undefined) {
    const reel = item.media.find((media) => media.kind === "instagram-reel");
    if (reel) reel.approval = patch.reelConfirmed ? "seller-confirmed" : "pending";
  }
  if (patch.approveForPublish) {
    if (!requiredFactsComplete(item)) throw new Error("Price, size, fabric, work and availability must be seller-confirmed before approval.");
    item.state = "approved-for-publish";
  }
  item.audit.push({ at: new Date().toISOString(), action: "operator-console-updated", actor: "operator" });
}

async function serveStatic(response, pathname) {
  const requested = pathname === "/" ? "index.html" : pathname.slice(1);
  const file = path.resolve(APP, requested);
  if (!file.startsWith(`${APP}${path.sep}`)) throw new Error("Invalid static path.");
  const content = await readFile(file);
  response.writeHead(200, { "content-type": mime[path.extname(file)] || "application/octet-stream" });
  response.end(content);
}

async function serveMedia(response, batchId, filename) {
  if (!/^[a-z0-9-]+$/i.test(batchId) || !/^[a-z0-9][a-z0-9._-]*$/i.test(filename)) throw new Error("Invalid media path.");
  const file = path.join(BATCHES, batchId, "media", filename);
  const content = await readFile(file);
  response.writeHead(200, { "content-type": mime[path.extname(file).toLowerCase()] || "application/octet-stream" });
  response.end(content);
}

createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const segments = url.pathname.split("/").filter(Boolean);
    if (request.method === "GET" && url.pathname === "/api/batches") {
      const entries = await readdir(BATCHES, { withFileTypes: true });
      const batches = await Promise.all(entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
        const batch = await getBatch(entry.name);
        return { id: batch.id, collection: batch.collection, seller: batch.seller, status: batch.status, itemCount: batch.items.length };
      }));
      return json(response, 200, batches);
    }
    if (request.method === "GET" && segments[0] === "api" && segments[1] === "batches" && segments[2] && segments.length === 3) {
      return json(response, 200, await getBatch(segments[2]));
    }
    if (request.method === "GET" && segments[0] === "media" && segments[1] && segments[2] && segments.length === 3) {
      return await serveMedia(response, segments[1], segments[2]);
    }
    if (request.method === "PATCH" && segments[0] === "api" && segments[1] === "batches" && segments[2] && segments[3] === "items" && segments[4]) {
      const batch = await getBatch(segments[2]);
      const item = batch.items.find((candidate) => candidate.slug === segments[4]);
      if (!item) return json(response, 404, { error: "Item not found." });
      patchItem(item, await readBody(request));
      await saveBatch(batch);
      return json(response, 200, item);
    }
    if (request.method === "GET") return await serveStatic(response, url.pathname);
    return json(response, 404, { error: "Not found." });
  } catch (error) {
    const status = error.code === "ENOENT" ? 404 : 400;
    return json(response, status, { error: error.message || "Unexpected error." });
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Catalog operator console: http://127.0.0.1:${PORT}`);
});
