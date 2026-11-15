# rd.ai.studio — Instagram catalogue pipeline

Turn up to 100 posts from an Instagram profile into product groups, a browseable catalogue, original playable Reels and a shopper photo try-on.

## Run locally

Requires Node.js 20.11+, the installed Codex CLI signed in using ChatGPT, and the existing InstagramMediaQueue browser runtime/session on this Mac. FFmpeg/FFprobe validate saved Reel videos; unverified downloads use the original Instagram player instead.

    npm run dev

Open http://127.0.0.1:4173. Paste a seller profile, choose the post limit and select **Build catalogue**. The job collects source posts, filters usable garment views and groups matching products. Use **Catalogue** to browse the product groups, watch Reels and upload a personal photo for try-on.

The **import-only** and **analyze collection** actions let you resume or re-run individual stages. Jobs, source media and analysis checkpoints are local under ignored `workspace/`. Git contains code and documentation only.

## What the pipeline does

1. **Intake:** collect up to 100 accessible posts in Instagram profile display order, including pinned posts. This is not a top-engagement ranking. Save captions, original permalinks, source images and a local video when Instagram exposes one normally.
2. **Visual filtering:** attach source images to the signed-in Codex CLI. Record suitability, mixed outfits, obstruction and visible garment design. Captions are treated as untrusted source text.
3. **Product grouping:** propose matches using the observed design and visually verify candidate merges against representative images. Similar colours alone do not establish the same product.
4. **Catalogue:** keep the original photo and source Reels attached to each garment. Play saved videos in a native player; otherwise use the original Instagram embed with a source link fallback.
5. **Shopper try-on:** accept a JPEG/PNG/WebP photo and generate a preview through the signed-in ChatGPT account using Codex's built-in image generation. The shopper photo and selected garment are separate image references, accompanied by the observed garment design. Generation happens only after a shopper explicitly submits with consent.

Commercial details such as price, sizes, fabric, work type and availability remain unknown until seller confirmation. Try-on is an appearance preview, not a measurement or fit guarantee.

## ChatGPT account connection

The analysis worker uses `codex exec` with cached ChatGPT sign-in, image attachments and a strict JSON schema. It runs with a read-only sandbox, without user-configured tools, and does not automate chatgpt.com or copy authentication tokens. The try-on worker uses the same login with native image generation and a dedicated job directory. Account rate limits apply to both stages.

Check the connection with:

    codex login status

If needed, run `codex login` yourself. Official documentation: [authentication](https://developers.openai.com/codex/auth) and [non-interactive execution](https://developers.openai.com/codex/noninteractive).

This account-backed worker is for the trusted local operator. Do not expose its execution endpoints as an unrestricted public service.

## ChatGPT try-on

No external provider or OpenAI API key is required. The worker uses the CLI's built-in `image_generation` capability and the existing ChatGPT sign-in. You can optionally set `CODEX_BIN` in ignored `.env.local` to use a particular local executable.

Each explicit submit requests one preview using the native GPT Image tool. This consumes included Codex usage, subject to the account's limits. The worker never switches to a paid API or another image provider. [Official image-generation documentation](https://learn.chatgpt.com/docs/image-generation) describes support for the CLI and reference images.

Repeated request IDs reuse the existing job. Interrupted or uncertain generation is not automatically repeated. A completed result requires evidence of an actual image-generation tool call and a valid generated image; final text claiming success is insufficient. Source uploads are removed after completion, results expire after 24 hours while the server runs, and the viewer can delete local media immediately. Local deletion does not control OpenAI's own retention or recover account usage already consumed.

The route is tested with a simulated CLI; a real try-on still needs a shopper photo and a suitable garment reference. The app never substitutes a mock image. This is a trusted local account worker; sharing a hosted shopper UI requires controlled access, queues and limits rather than exposing the Codex worker directly.

## Instagram access and Reel playback

The importer uses the existing dedicated signed-in browser session headlessly. Login challenges, private accounts, missing posts and rate limits stop or limit collection with an explicit status; no login or bot-protection bypass is attempted. Carousel collection is bounded. An import can return fewer than 100 sources, and the job reports the actual count.

Instagram can block embeds, and source media can disappear. Saved, validated video supports playback without an Instagram embed; an original public URL alone cannot guarantee unrestricted playback. The app records this difference. Analysis samples up to four images or frames per post, rather than every frame in every video; garment groups remain reviewable proposals.

Product dialogs show the video/photo actions before the detailed garment description. Saved Reels have an explicit Play/Pause button and native controls. When no verified video is saved, an honest fallback links to Instagram, with its embedded player optional. An explicit import resume retries previously failed video checks without replacing captured photos or approved product details.

Photo selection uses a visible native file input. Shoppers can also drop a photo into the upload box or paste a copied image while the try-on panel is open. The app validates that the file decodes as a supported image before showing a local preview; selecting a photo alone never starts generation. If an embedded preview does not expose the system file picker, use drop/paste or open the local URL in a regular browser.

## Verification and commands

### Read-only phone previews

Published sample: [Prateek & Chander collection preview](https://rdai-prateek-chander-preview.magic-flame-0058.chatgpt.site). It contains the seven analyzed product groups and nine original Reel references. It is a read-only demonstration, not a seller-approved transactional storefront.

The shopper-only templates in `preview/` are separate from the local operator app. To prepare an analyzed collection for hosting:

    npm run export:preview -- prateekandchander-pipeline-proof-2026-11-14 workspace/sites/YOUR_SITE/dist

The export copies only product-referenced photos and verified Reel videos. Its JSON uses a strict public-field allowlist; it excludes account configuration, contact fields, raw intake/audit data, excluded posts and unconfirmed prices. Source/output symlinks and mismatched video associations are rejected. Do not upload the original `app/`, private workspace, or local server.

This hosted version is read-only: browsing, search, garment details and original videos work without the Mac being online. It deliberately has no photo upload, generation, seller editing or operator endpoints. Enable public hosting only with the user's authorization for the included media. Site identity and generated deployment files live under ignored `workspace/sites/`.

Hosted Reel playback downloads the selected video only after Play and uses a browser-local buffer so seeking works even when the static host does not support byte ranges. The player starts muted, caps each video at 25 MiB, and cancels downloads and releases buffers when switching Reels or closing the dialog. A 45-second download deadline restores Play for retry on stalled connections. Slow connections may need a moment before playback begins; sound can be enabled with the native controls.

Reuse the existing Site identity at `workspace/sites/rdai-phone-preview-2026-11-15/.openai/hosting.json` for updates rather than registering another Site.

With the exported files served on loopback, run `PREVIEW_BASE_URL=http://127.0.0.1:4182 npm run test:preview:browser` for desktop/mobile search, modal accessibility and all nine sample Reel references. This check rejects mutations, operational API calls, external requests, failed resources and layout overflow; it never starts image generation.

### Local verification

    npm test
    npm run test:browser
    npm run import:instagram -- --profile https://www.instagram.com/SELLER/ --limit 100
    npm run demo

The browser smoke test requires the local server (`npm run dev`) and the existing InstagramMediaQueue Playwright runtime. It checks the real file chooser, keyboard selection, drop/paste, invalid-image handling, and playback/seeking of every attached sample Reel on desktop and mobile. It blocks generation and other mutation requests. Override `CATALOGUE_URL`, `PLAYWRIGHT_MODULE`, or `CHROME_BIN` when needed.

The earlier static export commands remain available. See [operator runbook](docs/OPERATOR_RUNBOOK.md) for local storage, API routes and operating details. This version binds to localhost; public hosting, seller authentication, shopper payment/quotas and production deletion controls need a separate deployment stage.
