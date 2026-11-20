import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import os from "node:os";
import path from "node:path";
import { importInstagramProfile, verifiedVideo, writeJson, extractVerifiedVideoFrames, cleanSourcePhoto, inspectInstagramPost } from "../scripts/lib/instagram.mjs";

const verification = { verified: true, verification: "ffprobe-frames-v1", durationSeconds: 12, frameCount: 360, width: 720, height: 1280, bytes: 100_000 };
function pngFrame(value = 0) { const png = Buffer.alloc(25);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(720,16);png.writeUInt32BE(1280,20);png[24] = value;return png; }

test("resume retries an earlier failed video check while retaining captured photos and approved analysis", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rd-instagram-video-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const batchId = "fixture-video-retry";
  const batchFile = path.join(root, "workspace", "batches", batchId, "batch.json");
  const images = [{ filename: "retry-photo.jpg", origin: "instagram-rendered-media" }];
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
    evaluate: async () => ({ sourceMatched: true, sourceMatchType: "post-canonical-metadata", caption: "Fixture caption", publishedAt: null, video: "https://scontent.cdninstagram.com/retry.mp4?bytestart=0&byteend=79&oh=fixture" })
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

test("decoded frames come only from a validated saved video, preserve provenance and never reuse screenshot filenames", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rd-frames-"));t.after(() => rm(root, {recursive:true,force:true}));
  const file = path.join(root,"ExactPost.mp4");await writeFile(file,"synthetic video bytes");let validates=0;const timestamps=[];
  const frames = await extractVerifiedVideoFrames(file,{shortcode:"ExactPost",maxFrames:3,videoValidator:async pathValue=>{assert.equal(pathValue,file);validates++;return verification;},frameExtractor:async(pathValue,{timeSeconds})=>{assert.equal(validates,1);assert.equal(pathValue,file);timestamps.push(timeSeconds);return pngFrame(timestamps.length);}});
  assert.deepEqual(timestamps,[1.8,6,9.6]);assert.equal(frames.length,3);
  for(const frame of frames){assert.match(frame.filename,/^ExactPost-decoded-[a-f0-9]{12}-frame-0[123]\.png$/);assert.equal(cleanSourcePhoto(frame),true);assert.equal(frame.origin,"instagram-decoded-video-frame");assert.equal(frame.sourceVideo.filename,"ExactPost.mp4");assert.match(frame.sourceVideo.sha256,/^[a-f0-9]{64}$/);assert.equal((await readFile(path.join(root,frame.filename))).length,25);}
  let extracted=false;
  await assert.rejects(extractVerifiedVideoFrames(file,{shortcode:"ExactPost",videoValidator:async()=>({...verification,verified:false}),frameExtractor:async()=>{extracted=true;return pngFrame();}}),/complete verified/);assert.equal(extracted,false);
  await assert.rejects(extractVerifiedVideoFrames(file,{shortcode:"ExactPost",videoValidator:async()=>verification,frameExtractor:async()=>Buffer.from("not decoded PNG")}),/valid PNG/);
  assert.equal(cleanSourcePhoto({filename:"old.png",origin:"instagram-visible-video-frame"}),false);assert.equal(cleanSourcePhoto({filename:"unknown.png"}),false);assert.equal(verifiedVideo({...verification,quarantined:true}),false);
});

test("a complete saved Reel repairs old screenshot images offline without opening Instagram", async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"rd-offline-frames-"));t.after(()=>rm(root,{recursive:true,force:true}));
  const batchId="offline-repair",directory=path.join(root,"workspace/batches",batchId),mediaDirectory=path.join(directory,"media");await mkdir(mediaDirectory,{recursive:true});await writeFile(path.join(mediaDirectory,"ExactPost.mp4"),"local-video-fixture");
  const file=path.join(directory,"batch.json"),old={filename:"ExactPost-frame-01.png",origin:"instagram-visible-video-frame"};
  await writeJson(file,{id:batchId,seller:{handle:"fixture"},collection:{name:"Fixture"},items:[],analysis:{status:"pending"},sourcePosts:[{id:"ig-ExactPost",shortcode:"ExactPost",url:"https://www.instagram.com/reel/ExactPost/",kind:"reel",order:0,status:"captured",images:[old],video:{filename:"ExactPost.mp4",...verification}}]});
  let extracted=0;
  await importInstagramProfile({root,profileUrl:"https://www.instagram.com/fixture/",limit:1,batchId,videoValidator:async()=>verification,frameExtractor:async()=>pngFrame(++extracted),playwrightModule:{chromium:{launchPersistentContext:async()=>{throw Error("Offline repair must never open Instagram");}}}});
  const saved=JSON.parse(await readFile(file,"utf8"));assert.equal(extracted,3);assert.equal(saved.sourcePosts[0].images.length,3);assert.ok(saved.sourcePosts[0].images.every(cleanSourcePhoto));assert.deepEqual(saved.sourcePosts[0].rejectedImages,[old]);assert.equal(saved.import.status,"complete");assert.equal(saved.items[0].media[0].origin,"instagram-decoded-video-frame");
});

test("a Reel without original media retains its source link instead of taking a browser screenshot",async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"rd-no-screenshots-"));t.after(()=>rm(root,{recursive:true,force:true}));const batchId="no-media",file=path.join(root,"workspace/batches",batchId,"batch.json");
  await writeJson(file,{id:batchId,seller:{handle:"fixture"},collection:{name:"Fixture"},items:[],sourcePosts:[{id:"ig-ExactPost",shortcode:"ExactPost",url:"https://www.instagram.com/reel/ExactPost/",kind:"reel",order:0,status:"pending",images:[],video:null}]});
  let currentUrl;const page={goto:async url=>{currentUrl=url;},waitForTimeout:async()=>{},url:()=>currentUrl,locator:selector=>{assert.equal(selector,"body","No screenshot or arbitrary article/main media fallback is allowed");return{innerText:async()=>"Public source"};},evaluate:async()=>({sourceMatched:true,sourceSelector:null,sourceMatchType:"post-canonical-metadata",caption:"Caption",video:null,poster:null})};
  await importInstagramProfile({root,profileUrl:"https://www.instagram.com/fixture/",limit:1,batchId,assetDownloader:async()=>{throw Error("No media URL exists");},playwrightModule:{chromium:{launchPersistentContext:async()=>({pages:()=>[page],close:async()=>{}})}}});
  const saved=JSON.parse(await readFile(file,"utf8"));assert.equal(saved.sourcePosts[0].status,"captured");assert.equal(saved.sourcePosts[0].url,"https://www.instagram.com/reel/ExactPost/");assert.deepEqual(saved.sourcePosts[0].images,[]);assert.match(saved.sourcePosts[0].imageWarning,/No clean original/);
  const intake=JSON.parse(await readFile(path.join(root,"workspace/incoming",`fixture-${new Date().toISOString().slice(0,10)}`,"intake.json"),"utf8"));assert.deepEqual(intake.items,[]);
});

test("media lookup binds the requested shortcode and ignores unbound recommendation videos",()=>{
  const makeArticle=(id,video)=>({querySelectorAll:()=>[{getAttribute:()=>`/reel/${id}/`}],querySelector:selector=>selector==="video"?{currentSrc:video}:null,setAttribute(){}});
  const unrelated=makeArticle("OtherPost","https://scontent.cdninstagram.com/wrong.mp4"),exact=makeArticle("ExactPost","https://scontent.cdninstagram.com/right.mp4");
  const inspect=(articles,metas={})=>runInNewContext(`(${inspectInstagramPost.toString()})("https://www.instagram.com/reel/ExactPost/")`,{URL,document:{querySelectorAll:()=>articles,querySelector:selector=>{const key=selector.match(/meta\[property="([^"]+)"\]/)?.[1];return key&&metas[key]?{content:metas[key]}:null;}}});
  const chosen=inspect([unrelated,exact]);assert.equal(chosen.sourceMatched,true);assert.equal(chosen.video,"https://scontent.cdninstagram.com/right.mp4");assert.equal(chosen.sourceSelector,'article[data-rdai-source-post="ExactPost"]');
  const rejected=inspect([unrelated],{"og:url":"https://www.instagram.com/reel/OtherPost/","og:video":"https://scontent.cdninstagram.com/wrong.mp4"});assert.equal(rejected.sourceMatched,false);assert.equal(rejected.video,null);
  const meta=inspect([unrelated],{"og:url":"https://www.instagram.com/p/ExactPost/","og:video":"https://scontent.cdninstagram.com/original.mp4"});assert.equal(meta.sourceMatched,true);assert.equal(meta.video,"https://scontent.cdninstagram.com/original.mp4");assert.equal(meta.sourceSelector,null);
});
