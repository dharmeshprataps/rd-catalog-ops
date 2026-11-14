import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { importInstagramProfile, verifiedVideo, writeJson } from "../scripts/lib/instagram.mjs";

test("resume retries an earlier failed video check while retaining captured photos and approved analysis", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rd-instagram-video-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const batchId = "fixture-video-retry";
  const batchFile = path.join(root, "workspace", "batches", batchId, "batch.json");
  const images = [{ filename: "retry-frame.png", origin: "instagram-visible-video-frame" }];
  const sourceUrl = "https://www.instagram.com/reel/retry/";
  await writeJson(batchFile, {
    id: batchId,
    seller: { name: "Fixture", handle: "fixture" },
    collection: { name: "Fixture collection" },
    status: "review-required",
    analysis: { status: "complete" },
    items: [{ id: "approved-garment", title: "Approved source", media: [{ kind: "instagram-reel", sourcePostId: "ig-retry", url: sourceUrl, playback: "instagram-embed", approval: "approved" }] }],
    sourcePosts: [{ id: "ig-retry", shortcode: "retry", url: sourceUrl, kind: "reel", order: 0, status: "captured", images, video: null, videoCheckVersion: "ffprobe-frames-v1", videoWarning: "Instagram exposed a partial MP4 or initialization fragment rather than a complete playable video." }]
  });
  let currentUrl;
  const navigations = [];
  const page = {
    goto: async (url) => { currentUrl = url; navigations.push(url); },
    waitForTimeout: async () => {},
    url: () => currentUrl,
    locator: (selector) => { assert.equal(selector, "body", "existing garment photos should not be captured again"); return { innerText: async () => "Fixture source" }; },
    on: () => {},
    off: () => {},
    evaluate: async () => ({ caption: "Fixture caption", publishedAt: null, video: "https://scontent.cdninstagram.com/retry.mp4?bytestart=0&byteend=79&oh=fixture" })
  };
  const playwrightModule = { chromium: { launchPersistentContext: async () => ({ pages: () => [page], close: async () => {} }) } };
  let downloads = 0;
  await importInstagramProfile({
    root, batchId, profileUrl: "https://www.instagram.com/fixture/", limit: 1, playwrightModule,
    assetDownloader: async (url, options) => {
      downloads += 1;
      assert.equal(new URL(url).searchParams.has("bytestart"), false);
      assert.equal(path.basename(options.file), "retry.mp4");
      return { bytes: 100_000, sha256: "fixture" };
    },
    videoValidator: async () => ({ verified: true, verification: "ffprobe-frames-v1", durationSeconds: 12, frameCount: 360, width: 720, height: 1280, bytes: 100_000 })
  });
  const repaired = JSON.parse(await readFile(batchFile, "utf8"));
  assert.equal(downloads, 1);
  assert.deepEqual(navigations, ["https://www.instagram.com/fixture/", sourceUrl]);
  assert.equal(verifiedVideo(repaired.sourcePosts[0].video), true);
  assert.deepEqual(repaired.sourcePosts[0].images, images);
  assert.equal(repaired.sourcePosts[0].videoWarning, undefined);
  assert.equal(repaired.items[0].title, "Approved source");
  assert.equal(repaired.items[0].media[0].approval, "approved");
  assert.equal(repaired.items[0].media[0].playback, "local-video");
  assert.equal(repaired.items[0].media[0].filename, "retry.mp4");
});
