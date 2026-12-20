# Instagram retailer catalogue: twelve-hour sprint

## Window and execution

- User request: research, improve and build solutions for retailers selling on Instagram without a proper online catalogue.
- Start: 20 December 2026, 16:06:19 Asia/Kolkata (`2026-12-20T10:36:19Z`).
- Hard deadline: 21 December 2026, 04:06:19 Asia/Kolkata (`2026-12-20T22:36:19Z`).
- Device-only heartbeat: `7fc8d33e-69b6-4d02-87f9-2ba9c271a9fa`, every thirty minutes, with the absolute deadline in its recurrence. Schedule creation and ACTIVE status verified through the app; the first cycle is running in the current chat.
- Work in the existing repository and chat. Local execution needs this Mac awake, connected and Codex available. A scheduled wake is an opportunity to continue, not a claim of twelve uninterrupted compute hours.
- Read this file and inspect Git, active jobs and deployment state before each cycle. Continue an existing useful task before starting another. Final thirty minutes are for verification and final reporting; do not begin work past the deadline or create a replacement loop.

## Product outcome

Help a seller turn original Instagram/photos/video content into a correct, organised, shareable mobile catalogue with little re-entry, then maintain it and receive contextual WhatsApp enquiries. Keep a backend-owned source of truth, private seller drafts, clear publication and a shared configurable storefront.

The current scope is in `docs/INSTAGRAM_TO_WEBSITE_PLAN.md`. V2 implementation status is in `v2/README.md`. AI grouping suggestions and seller correction are opportunities; model-image generation, virtual try-on, inventory quantities, checkout and payments remain excluded. Do not infer seller commercial facts or ownership.

## Guardrails for this sprint

- Research public sources through the existing local Firecrawl service. Record the URL, date, direct observation and interpretation separately. Competitor marketing does not validate retailer demand. If retrieval is unavailable, continue useful independent work without a paid fallback.
- No seller outreach, messages, account creation on third-party services, subscriptions, rented hardware or new paid provider calls. Do not restart older automations.
- Respect permissions, source ownership, Instagram access limits, existing job leases and bounded imports. Preserve services on ports 3002 and 3012. Keep secrets and customer media out of Git and public artifacts.
- Verify behavior at the appropriate level; no mirror tests or repeated unchanged suites. Follow the current Sites workflow for completed website changes, retain project/audience and verify deployment. Publishing application code does not authorize publishing private shop drafts.
- Log completed work, tests, exact commits/deployments, blockers and next steps below. Leave incomplete work clearly marked rather than claiming shipment.

## First-cycle baseline

- Repository started clean at `ec2e942` (isolated backend-first v2 application).
- Existing v2 supports email/password ownership, manual products, photo/video galleries, collections, themes, private preview, immutable publication history, Instagram source intake and real enquiry-intent metrics.
- Incoming `?product=ID` links already open the right product, and WhatsApp contains that URL. The gap is discoverable sharing and browser navigation, not a missing deep-link reader.
- The local research service is ready. SearXNG search and fresh bounded page reads are available; no hosted fallback used.
- Research owner: `retailer_research_sprint`, writing `docs/research/2026-12-20-retailer-catalogue-baseline.md`.

## Ranked, code-confirmed opportunities

1. **Recoverable media/import processing — shipped in Cycle 1.** Kind-scoped import controls and deliberate same-byte video recovery now prevent the reproduced stranded-upload failure. Resume reuses saved content and respects job/lease boundaries.
2. **Share exact products — shipped in Cycle 2.** Seller/customer Share and Copy controls use public product data, native/clipboard/manual fallbacks and consistent browser navigation. Incoming item links already existed and have been retained.
3. **Publication readiness — shipped in Cycle 3.** Backend-owned checklist and corrective links now explain missing essentials, preview unpublished shops privately and expose public controls after publication. Optional video processing is explained separately from photo publication.
4. **Product organisation and correction.** Research and design evidence-backed multi-post grouping, merge/split and cover review; preserve seller edits on re-import. Use existing permitted AI capabilities only, with explicit uncertainty and no invented commercial fields.

## Iteration log

### Cycle 1 — completed

- Research: [sourced baseline](research/2026-12-20-retailer-catalogue-baseline.md) checked WhatsApp Business, Storelink, Dukaan and KartMojo through local fresh reads. A generic storefront/WhatsApp offer has established alternatives. Reducing repeated entry and organising existing media is a hypothesis to validate, not established seller demand. No seller outreach or paid providers used.
- Fixed Instagram Imports to list/read/cancel/resume only Instagram collection jobs. Manual video validation can no longer be stopped from those controls.
- Added deliberate recovery: reuploading the same original MP4 requeues a failed/cancelled validation with the same asset/job IDs. Queued/leased/ready records remain intact, tenant scope is preserved and stale leases cannot complete recovered work.
- Added Resume import for blocked/partial/failed requests with duplicate-click protection and server-side exclusion of a second active import. Saved content and counts are retained. Media displays recovery guidance and refreshes the same asset's cached state.
- Fixed one pre-existing time-dependent v1 test fixture: its final metric call omitted the injected clock and therefore treated a November session as expired in December. The owner-event exclusion assertion remains, with extra checks for no recorded owner metrics. No production authentication/metrics behavior changed.
- Validation: 71/71 v2 tests, 314/314 existing tests, successful hosted build and clean whitespace check. Local headless browser verified resumed job/source/photo identity, double-tap deduplication, hidden video jobs, no external requests or JavaScript errors and no overflow at 320/390 pixels. The temporary local import was cancelled and the session logged out.
- Evidence stays local: `workspace/v2-recovery-full-suite.log`, `workspace/retailer-sprint-v1-regression.log`, `workspace/ui-proof/retailer-import-recovery-qa.json`, `workspace/ui-proof/retailer-import-recovery-mobile.png`.
- Published Site version **16** successfully on 20 December 2026 at `2026-12-20T10:44:12Z`; Site source commit `183434a27bf1030ea6633fb175c0af8c863b76ff`; deployment `appgdep_6b27b16572f8819193503d364fda5529`; project `appgprj_6af93fdd6bc081918b2ac47cf261ad6f`. Existing public audience retained; no private shop was published.
- App URL: https://rdai-prateek-chander-preview.magic-flame-0058.chatgpt.site/v2/seller

## Next-cycle handoff

### Cycle 2 — completed, started `2026-12-20T11:07:31Z`

- Repository started clean at `f1b3c5f`; live Site was confirmed active/public before opening source at `183434a27bf1030ea6633fb175c0af8c863b76ff` (version 16).
- Task: exact-product sharing for sellers and shoppers, with published-snapshot eligibility and consistent browser navigation. Existing incoming `?product=ID` behavior is retained.
- Customer implementation owner: `retailer_product_audit`, limited to storefront/sharing helper/tests. Seller implementation owner: `retailer_media_recovery_fix`, limited to product cards and published eligibility. Research owner: `retailer_research_sprint`, limited to official sharing guidance research.
- Planned acceptance: a share URL opens the exact product; native share has copy/manual fallback; cancellation is quiet; seller payload uses live title rather than private draft edits; never-published products have publication guidance, not public share actions; Back/Forward and direct-link close behave sensibly; private preview does not alter public URL or expose sharing.
- Research: [official product-sharing guidance](research/2026-12-20-product-sharing.md) distinguishes item links from catalogue links and product edit state from actual publication. Source statements, inferred design decisions and browser test requirements are separate. No outreach, paid calls or market-demand claims.
- Delivered seller **Share live**, using only IDs and titles in the actual current published snapshot. Every action rechecks publication; private draft titles/status do not control its payload. Never-published products offer **Publish to share**. Lookup failures offer **Check sharing again**. Pending lookups and manual-copy dialogs are cleaned up on navigation.
- Delivered customer **Share product** and **Copy link**, with native sharing, clipboard and selectable-link fallbacks. Share cancellation is quiet. Exact product URL and WhatsApp context match. A missing/withdrawn item shows an unavailable notice without disclosing drafts.
- Product modal state now follows the URL and browser Back/Forward. Direct-link refresh opens the right item; closing a direct-entry/reloaded modal stays in the shop. Unrelated query parameters, hash and history state are preserved. Private preview does not offer public sharing or mutate product URL state.
- Validation: 77/77 v2 tests (six new URL/device-fallback/history tests); local seller-to-customer browser QA with synthetic products checked published-title-vs-draft isolation, never-published product exclusion, stale publication removal, failed lookup, native cancellation, clipboard denial/manual selection, refresh/direct close, Back/Forward and preview privacy. Seller and customer layouts passed 320/390/1440 widths with no JavaScript errors or external requests. Mobile visual proof inspected. Existing 314 v1 tests were unchanged and last passed in Cycle 1; not redundantly rerun.
- Native device API results are exercised through controlled browser stubs. A physical iOS/Android share-sheet walkthrough remains a manual-device verification; in particular, a slow seller-side freshness request can consume transient activation. Clipboard/manual selection stays available when native sharing is denied. Do not claim native phone-device testing was completed.
- Evidence: `workspace/retailer-sharing-v2-tests.log`, `workspace/retailer-product-sharing-qa.mjs`, `workspace/ui-proof/retailer-product-sharing-qa.json`, `workspace/ui-proof/retailer-product-sharing-mobile.png`.
- Subagents reached a usage boundary during final integration; root completed the customer integration review, tests and browser checks. Do not purchase usage, redeem a reset or repeatedly restart failed subagents without the required user authorization; continue available main-agent work.
- Published Site version **17** successfully at `2026-12-20T12:28:01Z`; Site source commit `89664518da56fcc6a43282e7615bf78d9e9bbf1f`; deployment `appgdep_6b27c9c155988191af9415de45d3688f`. Same project/public audience; no live seller data or private publication was changed.

### Cycle 3 — completed, started `2026-12-20T12:37:30Z`

- Repository started clean at `c5e2d81`; existing Site was confirmed active/public. Source checkout opened at version-17 commit `89664518da56fcc6a43282e7615bf78d9e9bbf1f`.
- Task: backend-owned publication readiness shared with the real publish predicate, seller checklist with corrective links, private-preview-first controls for unpublished shops, and honest optional-video guidance.
- Root is implementing this cycle. Previous subagent usage boundary remains in the journal; no purchases, resets or repeated failed agent starts.
- Acceptance: checklist and publish agree on shop/contact/product/cover/branding blockers; endpoint is membership-scoped/read-only; pending/rejected optional videos do not block valid photos; checklist actions reach the right settings/product; unpublished shops expose private preview rather than a broken public link; server still enforces current-version and media fences at publication.
- Added a read-only, membership-scoped `/readiness` projection of the saved draft. It shares the publish predicate for contact, ready products, titles/covers and branding; returns corrective actions, optional-video counts, the checked draft version and publication permission. A version fence rejects a mixed snapshot. It is never included in the customer publication.
- Website now shows the checklist at the top of its appearance controls. Corrective actions focus the right Settings field or open the correct product. Failed checks offer retry without falsely claiming readiness. Saving the website refreshes its checklist.
- Publish preflights readiness, guides missing essentials to the checklist without sending a failed publish request, and preserves the current-version guard against silently publishing another session's edits. Server-side publication/media/membership fences remain authoritative.
- Unpublished Settings and sidebar now prioritise private preview. Public Open/Copy website controls appear after publication, and the interface refreshes after publishing. Optional pending/rejected videos are explained and do not block otherwise valid photo products.
- Validation: 82/82 v2 tests (five new readiness integration tests); membership/role isolation, no readiness mutation, publishing-predicate agreement, missing/withdrawn covers and branding, unique optional-video counts, preserved previous revisions and concurrent edits covered. Dedicated mobile browser QA passed missing-details guidance, exact corrective navigation, hidden unpublished links, pending-video publication, current-version review, failed-check fallback and 320/390/1440 layouts with no JavaScript errors or external requests. The existing full gallery/appearance/logo/hero/publish/customer/login browser journey also passed.
- Evidence: `workspace/retailer-readiness-v2-tests.log`, `workspace/retailer-readiness-qa.mjs`, `workspace/ui-proof/retailer-readiness-qa.json`, `workspace/ui-proof/retailer-readiness-mobile.png`, `workspace/retailer-readiness-full-ui.log`. All media/account data used for these tests was local/synthetic. Unchanged v1 tests were not redundantly rerun.
- Published Site version **18** successfully at `2026-12-20T12:48:37Z`; Site source commit `3310c513a1eac82d30d7fe7ea57b0804547df755`; deployment `appgdep_6b27ce96ded4819182edd2602b96f9d7`. Same project/public audience, no private shop publication or live seller-data mutation.

### Cycle 4 — completed, started `2026-12-20T13:07:31Z`

- Repository started clean at `61339c0`; current Site confirmed active/public. Task: attach verified saved source media to an existing product, preserving seller facts, cover and gallery order.
- Root is implementing; previous subagent usage boundary is still not past its reported reset time, so no repeated failed subagent starts.
- Design: extend the existing persisted `v2_sources.metadata_json.productIds` relationship, validate every linked ID against the exact shop and resolve Create/Open through those relationships. Keep a same-source/product link as an idempotent receipt, so retry or re-import does not restore media a seller deliberately removed. This reuses the current domain representation and requires no schema/data migration.
- Mutation will claim the current shop, product and source versions in one database batch, append only verified same-shop media, preserve existing facts/cover and use the existing gallery/Reel limits. Multiple products can be explicitly linked to one source; there is no automatic identity inference or destructive merge.
- Research: fresh local reads of Shopify's official product-media and add-media help pages completed with no failed/incomplete documents. These support keeping existing media, gallery order and featured-media choice explicit; they do not establish our Instagram grouping demand or promise automatic garment matching.
- Delivered **Add to existing product** in Imports: review saved files, choose an owned product, append missing usable media and original Reel link, then review the same product in its editor. Title, description, price, sizes, availability, status, cover and existing media order remain intact. Verified video-only sources can enrich existing products; new source products still require a ready photo. Linked source cards open the selected existing product and never silently create a duplicate.
- Same-shop relationships are validated before projection/use. A persisted pair is an idempotent receipt, so repeated calls or re-imports preserve later seller removals. Current shop/product/source versions, membership and media readiness are fenced in one atomic batch. Gallery/Reel limits reject the whole operation. Explicit links to several products get separate named Open actions; ambiguous Create/Open is rejected. Preview preparation cannot activate a linked manual draft.
- Validation: **92/92 v2 tests**, including ten new attachment integration tests. Local headless browser verified target selection, duplicate-click protection, unchanged seller facts/cover/order, stale-version recovery, multiple explicit linked products, cancel and public-snapshot isolation until a deliberate local publication. Passed 320/390/1440 widths with zero JavaScript errors or external requests. A 320px modal overflow found during QA was fixed with scoped wrapping/single-column actions and reverified. Synthetic local source ingestion used the real operator lease/upload path without any Instagram/AI calls. Unchanged v1 tests were not redundantly rerun.
- Research: [official media-management precedent and decision](research/2026-12-20-source-attachment.md). No retailer-demand, conversion or willingness-to-pay claim follows from competitor help pages. This release adds a post's usable files together; it requires seller review and is not automatic multi-garment segmentation, per-file source selection or product merge.
- Evidence: `workspace/retailer-source-attachment-v2-tests.log`, `workspace/retailer-source-attachment-qa.mjs`, `workspace/ui-proof/retailer-source-attachment-qa.json`, `workspace/ui-proof/retailer-source-attachment-mobile.png`. All accounts/media were local and synthetic; no schema migration or production content mutation.
- Published Site version **19** successfully at `2026-12-20T13:25:31Z`; Site source commit `e88aab448a25bab8937c4ba517cc65f34f7a1c24`; deployment `appgdep_6b27d73c08788191a423fffa42dd54f0`. Same project/public audience; no private seller publication changed.
- Live read-only checks confirmed exact local/deployed hashes for the attachment module, Imports UI and stylesheet; an anonymous attachment request returned 401. No customer/shop mutation was used for deployment verification.

Next cycle: review explicit per-file selection and multi-post garment grouping/correction against the current source attachment workflow, with saved-source provenance and seller edits preserved. Check research and actual code before adding another operation. Preserve unpublished-product privacy and the original deadline.
