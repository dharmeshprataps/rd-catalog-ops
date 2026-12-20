# Catalogue v2

The rebuilt application turns seller photos, videos and accessible Instagram posts into a database-backed catalogue. It includes a mobile-first seller workspace, a controlled website appearance editor and a shopper storefront. It runs beside the retained v1 application in this repository.

## What is delivered

- Email/password sign-up and sign-in, explicit shop memberships, multiple shops per account and private email-bound invitations. Passwords are salted hashes; sessions use separate v2 HttpOnly cookies.
- Photo-only products and ordered photo/video galleries, a selected cover, original Reel links, confirmed selling details, draft/active/archived states and collections. Concurrent edits return conflicts instead of silently replacing newer work.
- Per-product measurements for bust, waist, hips, blouse/skirt/dupatta length, inches/cm and explicit unconfirmed/estimated/confirmed status. Editable fit notes record inferred or seller-provided provenance independently; unknown physical measurements stay unknown.
- A seller can describe individual photos in the product editor, for example “Back of blouse with three tie fastenings”. The description belongs to that photo on that product. After publication, the enlarged photo and its thumbnail control describe the selected view. A blank description falls back to the dress name and photo position in the gallery.
- In **Media**, filter by **No current product** to find files that still need a dress. The filter checks saved draft and active product galleries. A logo or hero image can appear here even if it is visible on the website. Files with unknown usage are shown separately.
- In **Media**, select the saved front, back and detail views of a dress in the order you want them shown. Open them together in one product editor, adjust the cover or gallery order, and save the dress. Selection alone leaves the catalogue unchanged.
- A batch upload in **Media** or the product editor shows each filename and result. Retry interrupted files from the same screen. A video awaiting processing already has its original saved. After reloading, open **Media** to see what was saved and select any missing originals again. Saving a gallery is a separate product edit.
- Photo and MP4 uploads to private storage, with byte validation, content hashes and provenance. Products, branding and collections can use only assets belonging to their shop.
- In **Collection**, choose **Combine drafts** on the dress to keep. Select the duplicate, preview the resulting gallery and source links, then confirm. Both dresses must be private drafts that have never been published. The kept dress retains its cover, descriptions and selling details. The other dress keeps its original record in Archived. The operation also moves the duplicate’s collection and Featured placements to the kept dress. If the reply is interrupted, reopen Collection in the same browser tab and choose **Check previous combination**.
- In **Imports**, owners and editors can correct the product linked to a saved post. Move one link or remove it, including when a Reel shows multiple dresses. Use the product editor to change photos, videos, cover or original Reel links themselves.
- Appearance settings saved in the backend: three layouts, four palettes, serif/sans typography, image fit and shape, grid density, logo/hero, headline, featured products and section visibility/order. Configuration cannot contain arbitrary code or CSS.
- A private draft preview, explicit publication, immutable published history and restoration of an earlier publication. Preview and public pages use the same storefront renderer.
- In **Website**, **Dresses in your next publication** compares the saved dress list with the current live revision. It names dresses that would appear or disappear, including the old public title for a removal. When the list is the same, photos, prices and appearance can still change. A missing title or usable cover makes the comparison provisional.
- A backend-owned publication checklist with direct actions for missing contact details, ready products, titles/covers and branding. It shares the real publish predicate, explains optional video processing and keeps unpublished shop links focused on private preview.
- Open `/v2/seller?view=shops` for **Your shops**. The signed-in account sees three assigned shops per page, each with saved setup progress and its own workspace link. A published shop has a customer link. Private shops stay private until publication.
- A saved-progress setup overview on Collection, with one next action and four essentials: contact, original photos, a ready product and explicit publication. Existing imports/drafts are reused, and optional appearance/measurements do not block first publication. Accounts with no linked shop can deliberately create a separate private shop, with duplicate-click protection and reconciliation of ambiguous results.
- In **Collection → Collections**, use **Share collection** or **Copy link** to send the current published edit. The link opens that edit on the shopper’s phone and survives a published rename.
- Exact-product sharing: seller cards share the currently published product, while customer details offer Share product and Copy link. Native sharing falls back to clipboard or a selectable link. Product URLs survive refresh and browser Back/Forward; private preview does not expose sharing controls.
- Basic seller insights for the last 30 days: visits, product opens, Reel plays and WhatsApp taps, plus catalogue/import health. A WhatsApp tap measures contact intent, not a sent message or sale.
- In **Shop settings → Website insights → Dress activity**, see up to five dresses with recorded activity in the same 30 days. Dresses are ranked first by WhatsApp taps, then product opens. Each row also shows recorded Reel plays. Previously published dresses can appear, including after the seller archives them. WhatsApp taps measure attempts to open the chat.
- An outbound Mac worker for accessible Instagram source collection and complete video validation. Saved sources survive interrupted collection and remain available for review.

## Prateek & Chander sample handover

The main Site address serves the original sample until the bound pilot shop publishes through **Website → Publish**. After that action the main address opens the current seller-managed storefront. A previously shared sample dress link opens its exact product if the seller included it in that publication. An unavailable dress offers a way back to the collection. Restoring an earlier publication restores its set of dress links too.

The handover prepares editable drafts from the audited original photos and videos. Open **Collection** to edit a dress. When a dress has only a group photo, its cover stays empty. The seller can upload an individual photo and select **Make cover**. Saving a title or measurement keeps an unset cover pending. Qualitative fit notes begin as inferred and physical dimensions stay blank until entered. The seller can review the private website before publishing.

## Start locally

Use Node.js 22.13 or newer; the local adapter and tests use built-in `node:sqlite`. Run these commands from the repository root:

```sh
npm run v2:dev
```

Open [the local seller workspace](http://localhost:4192/v2/seller). Create an account and a shop, upload a product photo and save a product. The local database, object storage and generated operator secret stay under ignored `workspace/v2/local/`. `V2_PORT` overrides port 4192.

Use `localhost` consistently for browser sign-in. The development server binds to loopback and is not a phone-accessible deployment. It does not alter the existing v1 local database.

```sh
npm run v2:test
```

Tests use isolated local SQLite and storage fixtures. They cover authentication, membership, media validation, optimistic edits, publication isolation, job leases, source retries, migrations and worker interruption. They make no live Instagram or image-generation calls. With the hosted project dependencies installed, run `node --test v2/tests/d1/source-pagination.test.mjs` from the repository root to check filtered paging against the local D1 emulator and its SQL limits.

## Seller workflow and publication

1. Add photos/videos manually, or import an Instagram profile from **Imports**. The default is 30 accessible posts, with a limit of 100 in profile display order; this is not an engagement ranking.
2. Imported posts appear as saved sources with original links, captions and available verified media. Select **Create product** to make an editable draft from an unlinked source, or **Add to existing product** to choose which saved photos and videos to append to a dress. Its original Instagram link accompanies the selection. Existing details, cover and gallery order stay saved. The product editor opens for review; attachments remain private until publication. Linked posts offer **Open product** instead of creating a duplicate.
3. Confirm the product title and any known price, sizes, fabric, embellishment and availability. Unknown commercial details stay empty; price on request is supported. Choose a ready photo cover and mark the product ready for the website.
4. Set the shop's WhatsApp number with country code. Adjust appearance and inspect the private preview.
5. Publish. At least one active product, a ready photo cover for every active product and a valid WhatsApp number are required. Selected branding must also be ready.

Website shows a checklist for the **saved draft**, with actions leading to the relevant settings or product. Publish checks readiness first and opens that checklist when details are missing. Save unsaved edits before checking; a concurrent saved edit requires a reload and review. Optional pending/rejected video does not block valid photo products, and the checklist explains that a later publication is needed to include a newly processed video. Before the first publication, Shop settings and the sidebar offer private preview; public Open/Copy website controls appear after publication.

Saving a draft or marking a product active does not change the public website. Publish creates a consistent snapshot of the shop, active products, collections and appearance; customers read only the current published snapshot. Later edits stay private until the next publication. Restoring a published version creates another publication and keeps the current draft saved. The shop address cannot change after its first publication.

There is no studio approval step. Seller confirmation and publication are the normal workflow. The customer WhatsApp button opens the seller's chat with an enquiry prepared; it does not send a message automatically.

**Edit measurements** on a product opens its measurements area. Leave unknown numbers blank, enter a measured value or a reliable size chart, and choose its confirmation status. Changing units converts all supported entered values together and asks for review; an unsupported conversion keeps the original values and unit. Fit notes can reuse explicitly stated cut phrases from listing text, marked inferred. They do not supply numeric garment dimensions. Editing fit notes marks their source as seller-provided. These saved draft edits appear to customers only after publication, and **Ask for measurements** opens WhatsApp with the exact product name/link. Old publications and source-created products default to unconfirmed measurements without borrowing newer private values.

The setup overview reads saved backend records, so progress survives sign-out and device changes. Refresh retrieves current state; a failure does not fabricate zero counts or hide the collection. It does not start an Instagram import or publish automatically. A valid-format WhatsApp number is not proof of ownership, delivery or sales. Viewers can inspect saved setup, products, media, imports and the private website preview. Owners and editors can upload originals, manage imports, edit products and publish. An account can have a different role in each shop.

Use **Share live** in Collection to share a product from the actual current publication. Sharing rechecks that publication and uses its public title, so newer private draft edits stay private. A product that is not on the live website offers **Publish to share**; a failed publication check offers **Check sharing again**. Customer product details also provide **Share product** and **Copy link**. If device sharing or automatic copying is unavailable, a selectable link remains available. A removed or unknown product link displays an unavailable notice without disclosing private product details.

## Media and imports

Photos support JPEG, PNG and WebP up to 8 MiB each. MP4 uploads support up to 25 MiB each. A product can contain up to 24 photos and 12 videos, with up to 12 original Instagram references. Uploads are content-addressed per shop; retrying the same bytes reuses the asset.

An uploaded MP4 first remains **processing**. Server-side container checks do not establish complete playback: the Mac worker must validate the complete video with FFprobe before it becomes ready. If processing stops, explicitly upload the same original video to requeue a failed or cancelled validation without duplicating the asset or job. Active validation and ready videos are preserved. Video validation is separate from the Instagram Imports list and cannot be cancelled through import controls. Pending or rejected video is omitted from publication; ready product photos can still be published. Newly ready video requires a fresh publication to appear publicly. Public media supports byte ranges for playback and is accessible only when referenced by the current publication; drafts require actual shop membership.

Instagram intake accepts downloaded original photos or frames decoded from a verified original video, tied to the exact source post. Browser screenshots, sign-up overlays and unknown provenance are not accepted as product media. Source links remain available when usable media cannot be saved. Collection can finish with fewer posts than requested; login challenges and rate limits are reported without bypassing them. A later failure preserves already acknowledged sources and usable files. Use **Resume import** for a paused or failed request; completed cached work is reused. A shop cannot resume a second import while another is queued or collecting.

Imports currently **save sources; they do not semantically analyse, identify or group products with AI**. The seller creates and edits products from the saved source content. Uploading or pasting a Reel link alone does not promise a playable local video.

In **Imports**, browse saved posts 25 at a time with **Previous** and **Next**. Each page shows its own media counts and the shop’s total saved posts. You can open a linked dress or correct a post from a later page. Refresh reads the current page from the catalogue database. Choose **No linked dress** to find posts anywhere in the shop that still need organising. The count includes posts without a usable photo. A post linked to an archived dress still has a link and stays under **All saved posts**. If the last match on a later page gets linked, Imports returns to the first page of remaining matches.

When a saved post has no usable photo, open **Add a clean photo** in Imports. Choose a photo from this shop or preview a new original, compare it with the linked post, then confirm. The post identifies the photo as seller-selected. File validation checks the image format. The seller confirms that the garment matches the post. You can subsequently create a dress or attach the post to an existing dress. A successful upload also makes the original available in Media.

To start a new dress from a carousel, open **Imports** and choose **Choose files for new dress** (or **Create another dress** on a linked post). Enter the dress title, select the photos and videos that belong to it, and choose a selected photo as its cover. Save the private draft. Return to the same post to make a second dress from another selection. Choosing a different cover does not reorder the gallery. If a save reply is interrupted, reopen the post in the same browser tab to check that save before creating another dress.

For a carousel that shows several dresses, open **Add to existing product**, choose the destination and review the selected files. You can include all eligible files or select individual photos and videos. Newly added files follow their original order in the post. A file already in the destination gallery keeps its position. The chosen cover stays in place. Open the same post again to add a different selection to another dress or to add more views to an already linked dress. If a save response is interrupted, use **Retry this save** in the open dialog. After closing or reloading the page, inspect the destination gallery before starting a new selection. A completed request can be acknowledged again even if the seller subsequently edited the gallery. Video-only posts can supply videos to an existing dress.

## Mac worker

Install FFmpeg/FFprobe for video validation. Instagram collection also needs the existing dedicated InstagramMediaQueue browser runtime and a normal signed-in Instagram session on the Mac. Video-only processing does not need Instagram or ChatGPT access.

With the local server running, use a separate terminal:

```sh
# Process only pending MP4 validation jobs; do not collect Instagram.
npm run v2:worker -- --local --video-only

# Claim at most one MP4 job and exit.
npm run v2:worker -- --local --once --video-only

# Process Instagram collection and MP4 validation jobs.
npm run v2:worker -- --local
```

For the hosted backend, configure `V2_SITE_ORIGIN` as its HTTPS origin and `CATALOG_V2_WORKER_SECRET` as the same private secret held by the deployment. The worker reads environment variables and the ignored `.env.bridge` file; environment variables take precedence. It retains the legacy origin/secret fallback for existing operator configuration. Never put the secret in browser code, URLs, Git or screenshots.

```sh
# Use the configured hosted origin; connect outbound over HTTPS.
npm run v2:worker

# Hosted video validation only.
npm run v2:worker -- --once --video-only
```

The foreground worker needs the Mac awake and online. Stop it with Ctrl-C. Its cache is private under ignored `workspace/v2/worker-cache/`; the backend owns job status and leases. An offline worker does not prevent browsing an already published catalogue. Instagram collection allows one leased collection and five actual starts per rolling day; queued work waits for capacity.

## Hosted integration and existing owners

| Surface | Route or storage |
| --- | --- |
| Seller sign-in / workspace | `/v2/seller`, `/v2/seller/SHOP-SLUG` |
| Public shop | `/v2/s/SHOP-SLUG` |
| Authenticated seller commands | `/api/v2/shops/...` |
| Private draft representation | `/api/v2/shops/SHOP-ID/preview` |
| Private publication checklist | `/api/v2/shops/SHOP-ID/readiness` |
| Published representation | `/api/v2/storefront/SHOP-SLUG` |
| Guarded media | `/api/v2/media/ASSET-ID` |
| Private operator worker | `/api/v2/operator/...` |
| Database and media namespaces | `v2_` tables; `v2/` object keys |

Hosted v2 uses the existing D1 `DB` and private R2 `BUCKET` bindings, with separate tables, media keys, routes and session cookies. It can share a deployment with v1 without reading v1 catalogue state. The authoritative standalone SQL schema is [db/schema.sql](db/schema.sql); the hosted table declarations also live in [the shared Drizzle schema](../platform/hosted/db/schema.ts).

```sh
# Copy application source/web assets into the hosted project.
npm run v2:prepare

# Prepare both versions and build the hosted application.
npm run build
```

Preparation copies application files only, never worker caches, private uploads or credentials. Database schema application and hosted secret configuration are deployment steps; preparation and build do not publish a shop. Use the existing Sites deployment workflow for hosting.

Measurements add the bounded `v2_product_measurements` sidecar through hosted migration 0012. Local startup applies the matching additive table creation when reopening an older workspace, retaining accounts and originals. No backfill or sample media is embedded in a schema migration.

Hosted migration 0013 adds a photo-description column to existing product/media associations. Existing photos get an empty description. Reopening an older local workspace applies the same additive upgrade. Descriptions are held on product associations so an original can be described differently on two dress listings.

An existing production owner moves to v2 through the explicit, operator-authenticated `/api/v2/operator/migrate-owner` command. It identifies the exact legacy password account and email, preserves its password hash, and atomically creates the new shop, ownership and default appearance; an optional profile URL queues source intake. A stable request ID makes identical retries idempotent, while conflicting owners or inputs are rejected. The owner then signs in to v2 using their existing email and password. Migration creates no browser session, guesses no ownership and copies no old screenshot media. Ordinary v2 authentication reads only v2 identities. See [migrations/from-v1.mjs](migrations/from-v1.mjs) and its regression tests for the operator contract.

Model generation, virtual try-on, semantic AI product grouping, inventory management, checkout and payment collection are outside this v2 release. Earlier v1 generation and analysis commands remain historical tools, not parts of this workflow.

## Local recovery rehearsal

Run `node --test v2/tests/recovery-drill.test.mjs` to exercise restoring the database and original photos together in temporary directories. The drill checks the public dress, the seller’s private edit and an interrupted import. See the [recovery procedure and hosted limitations](../docs/LOCAL_CATALOGUE_RECOVERY.md).

## Browser integration tests

From the repository root, run `npm run v2:e2e`. The versioned Playwright suite runs real seller and shopper journeys in Chromium at 390px and 1280px. Each test starts the local catalogue HTTP server on an ephemeral loopback port with its own temporary SQLite database and original-file storage. Fixtures use generated accounts, photos and a one-second moving video pattern. The playback test requires local ffmpeg with the libvpx-vp9 encoder on PATH. The WhatsApp assertion checks the destination, dress name and product link without sending a message.

On a fresh checkout with Node 22.13 or newer, install the locked runner with `npm ci --prefix v2/e2e`, then run `npm --prefix v2/e2e exec -- playwright install chromium`. The latest HTML report is `workspace/browser-tests/report/index.html`. Failed tests retain a screenshot and trace in `workspace/browser-tests/results/`. The **Catalogue Playwright** GitHub Actions workflow runs on pull requests targeting main and pushes to main. To run it on demand, select **Actions → Catalogue Playwright → Run workflow**. On failure, download the report and traces from the run’s artifacts within seven days.
