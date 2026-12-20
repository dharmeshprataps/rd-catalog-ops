# rd.ai.studio — catalogue backend and fixed storefronts

## Current v2 application

The fresh backend-first rebuild is implemented under [`v2/`](v2/README.md): a mobile seller workspace for photos, videos and saved Instagram sources; product galleries and collections; a website appearance editor; and explicitly published shopper catalogues with WhatsApp enquiries. See the **[v2 setup and operating guide](v2/README.md)** for delivered features, local development, tests, video processing, hosted routes and existing-owner migration.

Run `npm run v2:dev` and open `http://localhost:4192/v2/seller`. Hosted v2 uses `/v2/seller`, `/v2/s/SHOP-SLUG` and `/api/v2/`, with isolated `v2_` tables and private media keys alongside the retained v1 application. Draft edits remain private until the seller publishes. A valid WhatsApp number and ready product photo covers are required for publication.

Instagram imports save original sources; sellers create products from them. Semantic AI grouping, model-image generation and virtual try-on are outside v2. The [rebuild plan](docs/INSTAGRAM_TO_WEBSITE_PLAN.md) and [user stories](docs/USER_STORIES.md) provide design context. The remainder of this README documents retained v1 and earlier operator workflows; use the v2 guide for the rebuilt application.

One canonical catalogue backend, with a fixed mobile-first seller workspace and shopper storefront. Shops, captured posts, source links, photos and videos are saved before they are presented through a shop link. Instagram is an optional intake source, not a website generator.

## Server-first architecture

    Seller edits / video uploads / Instagram intake
                         ↓
    Canonical catalogue commands → database + media
                         ↓
    Read-only storefront BFF v1 → fixed mobile storefront

The backend owns shops, products, captured Instagram posts, media, provenance, access, publication and try-on jobs. Manual entry, video uploads and Instagram intake all use the same product commands and validation rules. New shops are database records, not new generated codebases or deployments. Product edits appear on the next data fetch without rebuilding the website. Media records point to durable object storage; opening a catalogue never needs to fetch files from the Mac or scan Instagram again.

Captured Instagram content is stored independently of AI grouping. The private worker saves each original post's URL, profile order, caption and media bindings in `instagram_captured_posts`. If grouping fails, the database-backed preview can still show those records as original source posts, without pretending that they are reviewed products. The seller workspace exposes the same saved sources separately from editable product listings.

The **BFF is a backend-for-frontend adapter**, not a layout generator. Its response contains shop/product data and a small fixed capability contract. It cannot send HTML, CSS, components, arbitrary sections, executable code or navigation definitions. The client rejects unknown fields, unsupported schema versions, mismatched shop identities, unsafe media and oversized payloads before rendering. Layout changes require an intentional frontend code release.

- `GET /api/storefront/v1/shops/SHOP-SLUG`: published data for the fixed storefront.
- `GET /api/storefront/v1/demo`: optional read-only demonstration using the same contract.
- `/api/platform/*`: authenticated seller commands; never a layout or storefront data source.
- `POST /api/platform/intake`: record an Instagram source and create a private canonical draft. It does not fetch, analyse, upload media or publish.

The MVP runs these independent modules in one Worker, backed by D1/R2; this is a logical service boundary, not a claim that multiple infrastructure services are already deployed. The repository and command interfaces allow the catalogue backend to move later without redesigning the storefront contract. The previous unversioned shop endpoint remains compatibility-only; the storefront no longer fetches it or falls back to static `catalogue.json`.

### Instagram creates backend drafts first

Reel entry in the seller workspace records the source through the intake API, then edits the returned canonical product. Publication still requires a separate explicit seller action with confirmed facts. Canonical source IDs and request receipts prevent retries from creating duplicates or overwriting seller edits; distinct garment units in the same Reel remain separate products.

For an already completed analyzed batch:

    npm run plan:instagram -- --batch BATCH_ID --out workspace/instagram-intake-plan.json --shop SHOP-SLUG

This creates a private, versioned plan containing only allowed backend draft requests—not HTML, frontend files or confirmed commercial facts. In the seller workspace, import the plan into the intended shop and explicitly create the private drafts; reviewed covers and selling details are added separately. Replays reuse existing backend records. Incomplete/raw analyses are rejected rather than presented as finished products. This plan step makes no network or image-generation calls.

`npm run build` builds the shared server/BFF/frontend application. It does not require an Instagram batch or build a separate website per seller. Reviewed sample media is optional and used only by the explicitly marked backend demo. `build:legacy` and static-export utilities are retained only for older offline review artifacts, not the production architecture.

The seller workspace is published at [the seller portal](https://rdai-prateek-chander-preview.magic-flame-0058.chatgpt.site/seller). The root catalogue remains a read-only sample; each seller's own published collection is served at `/s/SHOP-SLUG`.

### Import directly from an Instagram profile

In **Collection → Import from Instagram**, paste a public profile link or handle, choose a post limit (up to 100), and start the import. The backend records a private job, and the trusted Mac worker collects accessible posts, analyzes garment images with the existing ChatGPT login, groups matching products, and returns private drafts with original source references and available media. Review the drafts and confirm the selling details before publishing.

The Mac worker connects outbound over HTTPS; it does not expose a Mac port or share Instagram cookies or ChatGPT credentials with sellers. Instagram imports no longer require studio approval for each shop. Processing needs an online worker and the existing Instagram and ChatGPT sessions. Instagram login challenges and rate limits are reported rather than bypassed. A completed import may contain fewer posts than requested. The import does not generate model images or publish seller products.

Use the existing private `.env.bridge` for the site origin and bridge secret. The old `INSTAGRAM_ALLOWED_SHOPS` setting is no longer used. Try-on retains its separate `TRYON_ALLOWED_SHOPS` configuration.

    npm run instagram:worker:check
    npm run instagram:worker:start

The worker is a foreground process. Keep the Mac awake and the worker running for hosted imports. Interrupted or uncertain account analysis is not repeated automatically; completed result transfers can be retried without running analysis again. The advanced JSON-plan import remains available for already analyzed batches.

An operator can also prepare a shop before its first sign-in through the private bridge's `provision` command, then queue a test with `start`. That handover flow is tied to a hash of the intended account email and receives its real owner only after Sites verifies that account at sign-in. A prepared shop cannot replace an account's existing shop or be reassigned after claiming. Operator commands require the private bridge credential; they are not seller or public browser endpoints.

### Demo-first outreach

Start with `npm run outreach:intro -- @sellerhandle` for the shared public demo and offer. After a positive reply, run `npm run outreach:prepare -- @sellerhandle --seller-replied`. This creates or reuses a prospect, queues the first **30 accessible posts** in profile order (including pinned posts), and produces a separate read-only preview when the import completes. No seller email, sign-up or studio approval is needed to prepare and share that sample. Commercial details remain unconfirmed; normal seller drafts are not published to expose the demo.

Use `--wait` to wait for the ready result and suggested outreach text, `outreach:list` to see registered prospects, and `outreach:status -- PROSPECT_ID` to check an existing preparation. Sending requires an explicit `--send-dm` for a named shop. Replies are reviewed manually. Re-running the same handle reuses its original prospect/import instead of repeating account-backed analysis. See [the outreach runbook](docs/OUTREACH_RUNBOOK.md).

The queue supports a bounded backlog with one processing import and five actual starts per rolling day. Offline or capacity-waiting work remains queued. Account limits and source-access failures remain visible; interrupted analysis does not automatically restart. Try-on remains separate.

Instagram photos must be downloaded original media or frames decoded from a complete verified video. Browser screenshots and unknown image provenance are rejected by the Mac bridge and the hosted import upload endpoint. Media must be tied to the requested post; a recommendation or a sign-up interstitial cannot become its cover. Missing or failed images show an explicit unavailable state with the original post link. Older export receipts without trusted photo provenance fail closed instead of reusing previously uploaded screenshots.

To repair an existing captured import without another Instagram scan or AI run, export its current source IDs and photo/video bindings to a private JSON snapshot, then run `node scripts/repair-instagram-source-media.mjs --job JOB_UUID --snapshot SNAPSHOT_PATH`. This prepares a private, stable recovery plan from existing verified local videos and direct photos. Review its decoded covers before repeating the command with `--apply`. The repair uploads new immutable files and changes only the exact captured source media bindings through compare-and-swap updates; it preserves source links, captions, videos and customer products. A partial run resumes from its private ledger without repeating completed uploads. A source without clean local media retains its original link and an empty image list.

## Mobile seller platform

The hosted `/seller` workspace is separate from the trusted Mac operator console. Sellers sign in or create an account using **email and password**; ChatGPT sign-in is not required for new seller accounts. Passwords have an eight-character minimum, are stored only as salted hashes, and sessions use secure HttpOnly cookies. Each `/seller/SHOP-SLUG` link opens that specific database shop after authentication and authorization. A seller can manage multiple shops through explicit membership, and the workspace displays a selector when needed.

Shop creation and login are separate. An operator can prepare a shop and its content first, then issue a private access link for the intended email with `npm run seller:invite -- --shop SHOP-SLUG --email SELLER-EMAIL`. That command sends no message. The seller follows the link and signs in or chooses their own password to create an account. Knowing an existing shop's email address or Instagram handle does not grant access. Existing Sites identities remain compatible for previously owned shops, but an unverified password signup never claims a legacy prepared shop by email alone.

Opening an invitation first saves its authorization in a signed, secure HttpOnly cookie for 30 minutes, then removes the secret from the address. Refreshing the sign-in page or retrying an incorrect password preserves that invitation. An already signed-in password account can accept its own invitation without creating another account. Successful acceptance and sign-out clear the pending cookie. The private operator bridge can repair an existing account through `seller-invite/assign` with an exact account ID and valid email-bound invitation, or revoke a specific membership through `seller-invite/revoke`; these operations never reset the password, create a session, or change the shop's stored owner.

Sellers enter their **WhatsApp number with country code** in Shop settings. Each account can edit only the shops it owns or has been invited to manage. The backend returns the selected shop's catalogue link; an ungrouped prospect points to its saved-source preview, while published shops use `/s/SHOP-SLUG`.

Create a product directly from photos, original videos or Instagram Reel links. Each product can contain up to 24 ordered JPEG/PNG/WebP photos (up to 8 MiB each) and 12 videos or Reel references (uploaded MP4 files up to 25 MiB each). Sellers can choose a cover, reorder media and remove attachments before saving. Photo-only products do not require a video or Reel. Upload batches retain completed files if a later upload fails or is cancelled. Existing products keep their media when edited through older clients.

A Reel link is saved as a source link, not silently downloaded or advertised as a locally playable video. Drafts stay private, including every gallery attachment. Publishing requires explicit confirmation of the product details and a configured WhatsApp number. Stock status, edits and archiving are reversible; stale edits return a conflict instead of overwriting newer changes. Removing a gallery attachment removes its public association after saving; the stored file is not destructively deleted from other products that may use it.

Customers browse `/s/SHOP-SLUG` on their phones and tap **Enquire on WhatsApp**. This opens the seller's chat with the product and catalogue link prefilled; no message is sent automatically. The site uses D1 for durable records and private R2 storage for uploads; browser storage is not the database.

The customer gallery supports thumbnails, previous/next controls, keyboard navigation, horizontal swipes and an enlarged detail view. The seller's selected cover is used on the collection card. Reel switching pauses and releases the previous video; an original Instagram source link remains available when a local video cannot be played.

### Seller insights

The **Insights** tab shows 7- or 30-day shop visits, sessions opening products, sessions tapping WhatsApp, contact-intent rates, product impressions/opens/Reel plays, coarse traffic channels and current catalogue tasks. Import results and missing covers/details are included. A WhatsApp tap measures an attempt to open a chat, not a sent message or a sale. Audience measurements begin with this release; there is no fabricated historical traffic.

The fixed storefront sends a small first-party event allowlist only for real shops. Anonymous browser sessions rotate after 30 minutes of inactivity; the server stores a shop/day-specific hash, not the raw session ID. No customer photos, account identity, IP address, raw search text or full referring URLs enter analytics. Seller previews, the demo and recognized bots are excluded. Card impressions need a second at half visibility. Reports are owner-only, deduplicated and limited to the past 30 days. Bounded cleanup runs on later metrics/report requests, so physical deletion can lag for idle shops. Pilot limits are 1,000 sessions per shop/day and 100 event slots per session/day. Client-side blocking and absent attribution can make measurements incomplete.

### Hosted try-on → private Mac worker

The website submits a private, consent-based job. The Mac connects **outbound over HTTPS**, claims one job at a time, uses the existing signed-in native ChatGPT image-generation worker, and returns only a verified generated image. No public Mac port, browser automation, shared ChatGPT login, API key or paid-provider fallback is exposed. The Mac must remain awake and connected. [Official image-generation documentation](https://learn.chatgpt.com/docs/image-generation) explains the included Codex usage limits; every preview consumes that allowance.

To protect the account, only operator-approved shop slugs in hosted `TRYON_ALLOWED_SHOPS` can submit jobs. Sellers cannot enable themselves. This pilot also requires shopper sign-in, explicit photo consent, a published garment photo, a fresh request ID, no active job, and a limit of two requests per person / five total per rolling 24 hours. Duplicate requests and uncertain interrupted generations never automatically regenerate. The old read-only sample remains separate from live seller shops.

    npm run bridge:configure -- --site https://YOUR-PUBLISHED-SITE
    npm run bridge:check
    npm run bridge:start

Configuration is generated in ignored, mode-600 `.env.bridge`; it is never included in the hosted artifact. Set the same `TRYON_BRIDGE_SECRET` as a secret using Sites environment controls, and set `TRYON_ALLOWED_SHOPS` to an explicit comma-separated approved slug list. Starting the worker with no approved shops cannot create public generations. The worker is a foreground process, not an installed login daemon; stopping its terminal/process or putting the Mac to sleep makes it unavailable.

Request and result **access expires after 24 hours**. Explicit removal fences future completion and removes stored files. Physical expired-image cleanup runs when the Mac worker connects; files can remain in private storage while it is offline. Cancellation cannot recall processing already started at OpenAI or guarantee removal of an unproven late native-tool cache artifact. No broad sweep of shared generated images is used. Keep the page open: its private result token is held only in memory and is not a public URL.

For development, run `npm run prepare:platform` then `npm run dev:seller`. The provided Sites development sign-in simulation works only on loopback; production identity remains Sites-owned. Source lives in `platform/hosted`, `platform/backend`, `platform/seller` and `preview`. Only reviewed sample assets are copied by the preparation script. `npm test` includes ownership, upload, queue, storage-race and simulated native-worker regression checks; it does not make real image-generation calls.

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
