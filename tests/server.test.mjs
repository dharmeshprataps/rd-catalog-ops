import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createCatalogServer, patchItem, validReel, loadLocalSettings } from "../scripts/dev-server.mjs";

test("legacy external provider dotenv paths are not followed", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rd-catalog-settings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, ".env.local"), "FASHN_ENV_FILE=unrelated.env\n");
  await writeFile(path.join(root, "unrelated.env"), "RD_TEST_EXTERNAL_MARKER=must-not-load\n");
  const settings = await loadLocalSettings(root);
  assert.equal(settings.RD_TEST_EXTERNAL_MARKER, undefined);
});

test("Reel edits keep other matching source Reels and reject unsafe origins", () => {
  const item = { title: "Test", facts: {}, media: [{ kind: "instagram-reel", url: "https://www.instagram.com/reel/first/" }, { kind: "instagram-reel", url: "https://www.instagram.com/reel/second/" }] };
  patchItem(item, { reelUrl: "https://www.instagram.com/reel/replacement/" });
  assert.equal(item.media.length, 2);
  assert.equal(item.media[1].url, "https://www.instagram.com/reel/second/");
  assert.equal(validReel("https://www.instagram.com/reel/okay/"), true);
  for (const url of ["javascript:alert(1)", "http://instagram.com/reel/a/", "https://instagram.com.evil/reel/a/", "https://user@instagram.com/reel/a/"]) assert.equal(validReel(url), false);
});

test("removing a required fact revokes a previously approved listing", () => {
  const item = { state: "approved-for-publish", facts: Object.fromEntries(["price", "size", "fabric", "work", "availability"].map((key) => [key, { value: "confirmed", status: "seller-confirmed" }])), media: [] };
  patchItem(item, { facts: { fabric: "" } });
  assert.equal(item.state, "needs-seller-review");
  assert.throws(() => patchItem(item, { approveForPublish: true }), /Confirm price/);
});

test("replacing a Reel URL cannot keep another source's local video or matching metadata", () => {
  const item = { facts: {}, media: [{ kind: "instagram-reel", url: "https://www.instagram.com/reel/original/", filename: "original.mp4", playback: "local-video", sourcePostId: "ig-original", role: "mixed-product-video", mixedProducts: true, videoWarning: "Old source warning" }] };
  patchItem(item, { reelUrl: "https://www.instagram.com/reel/replacement/" });
  const reel = item.media[0];
  assert.equal(reel.url, "https://www.instagram.com/reel/replacement/");
  for (const key of ["filename", "playback", "sourcePostId", "mixedProducts", "videoWarning"]) assert.equal(reel[key], undefined, `${key} must not transfer between sources`);
  assert.equal(reel.role, "product-video");
});

test("saving an equivalent Reel URL preserves its local video and matching metadata", () => {
  const item = { facts: {}, media: [{ kind: "instagram-reel", url: "https://www.instagram.com/reel/original/", filename: "original.mp4", playback: "local-video", sourcePostId: "ig-original", role: "mixed-product-video", mixedProducts: true }] };
  patchItem(item, { reelUrl: "https://instagram.com/reel/original?utm_source=review", reelConfirmed: true });
  assert.equal(item.media[0].filename, "original.mp4");
  assert.equal(item.media[0].playback, "local-video");
  assert.equal(item.media[0].sourcePostId, "ig-original");
  assert.equal(item.media[0].role, "mixed-product-video");
  assert.equal(item.media[0].mixedProducts, true);
  assert.equal(item.media[0].approval, "seller-confirmed");
});

test("selecting another attached Reel retains only that source's local video", () => {
  const item = { facts: {}, media: [{ kind: "instagram-reel", url: "https://www.instagram.com/reel/first/", filename: "first.mp4", sourcePostId: "ig-first" }, { kind: "instagram-reel", url: "https://www.instagram.com/reel/second/", filename: "second.mp4", playback: "local-video", sourcePostId: "ig-second" }] };
  patchItem(item, { reelUrl: "https://instagram.com/reel/second" });
  assert.equal(item.media.length, 1);
  assert.equal(item.media[0].filename, "second.mp4");
  assert.equal(item.media[0].sourcePostId, "ig-second");
});

test("local HTTP flow: catalogue, progress, media seeking, mutations and origin boundary", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rd-catalog-server-"));
  await mkdir(path.join(root, "app"));
  await writeFile(path.join(root, "app", "index.html"), "<h1>Catalogue</h1>");
  const batchDir = path.join(root, "workspace", "batches", "test-batch");
  await mkdir(path.join(batchDir, "media"), { recursive: true });
  await writeFile(path.join(batchDir, "media", "reel.mp4"), Buffer.from("0123456789"));
  const item = { id: "one", slug: "one", title: "Lehenga", facts: { price: { value: null, status: "unknown" } }, media: [], audit: [] };
  await writeFile(path.join(batchDir, "batch.json"), JSON.stringify({ id: "test-batch", seller: { name: "Seller" }, collection: { name: "Test" }, items: [item] }));
  let generationCalls = 0;
  const pipeline = { capabilities: async () => ({ analysis: { enabled: true } }), listJobs: async () => [], getJob: async (id) => ({ id, status: "completed" }), startRun: async (body) => ({ id: "run", limit: body.limit }), startImport: async (body) => ({ id: "job", limit: body.limit }), startAnalyze: async (body) => ({ id: "job", batchId: body.batchId }) };
  const tryon = { config: () => ({ enabled: true, provider: "chatgpt", requiresApiKey: false }), create: async () => { generationCalls++; return { id: "tryon", status: "processing" }; }, get: async (id) => ({ id, status: "processing" }), remove: async () => ({ deleted: true }), media: async () => ({ data: Buffer.from("image"), contentType: "image/png" }) };
  const server = await createCatalogServer({ root, pipeline, tryon });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); await rm(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (url, method = "GET", body, headers = {}) => fetch(base + url, { method, headers: { "content-type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal((await request("/api/health")).status, 200);
  assert.equal((await (await request("/api/batches")).json())[0].itemCount, 1);
  assert.equal((await (await request("/api/pipeline")).json()).capabilities.analysis.enabled, true);
  assert.equal((await request("/api/pipeline/import", "POST", { profileUrl: "https://www.instagram.com/test/", limit: 100 })).status, 202);
  assert.equal((await (await request("/api/pipeline/run", "POST", { profileUrl: "https://www.instagram.com/test/", limit: 100 })).json()).id, "run");
  assert.equal((await request("/api/pipeline/analyze", "POST", { batchId: "test-batch" })).status, 202);
  const range = await request("/media/test-batch/reel.mp4", "GET", null, { range: "bytes=2-4" });
  assert.equal(range.status, 206); assert.equal(await range.text(), "234");
  assert.equal((await (await request("/api/tryon/config")).json()).provider, "chatgpt");
  assert.equal(generationCalls, 0, "reading the catalogue never starts image generation");
  assert.equal((await request("/api/tryon", "POST", { consent: true }, { origin: "https://other-site.example" })).status, 403);
  assert.equal(generationCalls, 0, "a cross-site request cannot submit image generation");
  assert.equal((await request("/api/batches/test-batch/items/one", "PATCH", { title: "Updated", approveForPublish: true })).status, 400);
  assert.equal(JSON.parse(await readFile(path.join(batchDir, "batch.json"), "utf8")).items[0].title, "Lehenga", "failed approval is atomic");
  assert.equal((await request("/api/batches/test-batch/items/one", "PATCH", { title: "Updated" })).status, 200);
  assert.equal((await (await request("/api/batches/test-batch")).json()).items[0].title, "Updated");
  assert.equal((await request("/api/tryon", "POST", { consent: true })).status, 202);
  assert.equal(generationCalls, 1);
  assert.equal((await request("/api/tryon/tryon", "DELETE")).status, 200);
  assert.equal((await request("/workspace/batches/test-batch/batch.json")).status, 404);
});
