# Catalogue backend review, 20 December 2026

The review covered the backend that serves the current v2 seller portal and storefront. The legacy platform remains a compatibility surface. The most valuable changes in this pass were in the product read path and the transaction that selects a dress cover. The existing split between seller drafts, immutable publications, the database and original media storage is worth retaining.

| Area | Evidence from this review | Result |
| --- | --- | --- |
| Product reads | On the previous source, opening one dress in a 12-dress fixture returned 12 product rows and 12 gallery rows to the application. The projector walked the entire gallery for each product. | [#23](https://github.com/dharmeshprataps/rd-catalog-ops/issues/23) introduced one product read module for list, detail, create and update responses. Detail scopes both SQL statements to the product and shop. Lists group ordered gallery rows once. Publication queries constrain both active products and ready media in SQL. |
| Cover selection and competing changes | An omitted cover followed an unordered asset query. A separate test changed a selected photo from ready to pending between validation and commit; previously the dress edit still succeeded. | [#24](https://github.com/dharmeshprataps/rd-catalog-ops/issues/24) derives the default from the first ready photo in submitted order. A chosen ready cover is checked inside the same database transaction as the product change. The losing save returns a conflict and preserves the product, gallery and draft version. Existing covers and explicit empty covers retain their meanings. |
| Publication history | Listing revisions transferred up to 50 complete storefront documents into the Worker solely to count products. The regression test detected the full snapshot field on the old route. | [#26](https://github.com/dharmeshprataps/rd-catalog-ops/issues/26) returns four scalar fields per revision. Counts still come from each immutable snapshot. Missing or malformed product arrays yield a service error. SQLite still reads the stored JSON to count it. |
| Membership, publication and worker retries | Writes in the reviewed product paths use shop membership, a draft version and a transaction token. Publication and rollback use snapshots. Worker leases expire, validation jobs retry, and selected-media requests record durable receipts. The existing suites exercise these paths with local adapters. | Preserve these boundaries as features grow. No new guarantees about all endpoints, hosting failures, or distributed latency follow from these checks. |
| Migrations and disaster recovery | The repo has additive schema upgrade tests and separate database and object-store adapters. The review found no exercised end-to-end operator restore of both data stores together. | [#25](https://github.com/dharmeshprataps/rd-catalog-ops/issues/25) tracks an isolated restore drill including media bytes, a private draft, a published revision and a resumable job. Hosted backup retention, restore permissions and recovery time remain unverified. |

## Verification

At the supported limit, a synthetic SQLite shop held 500 dresses and 18,000 gallery associations. Reading one dress returned one product row and its 36 media rows to the application. With 250 active dresses and one pending video in each gallery, the publication read returned 250 product rows and exactly 8,750 ready media rows. This measures returned records, not production response time. A 51-revision fixture returned the newest 50 sets of history metadata with their individual historical counts.

Five new regression tests cover scoped reads, the capacity fixture, cover ordering, the write-time readiness race and publication history. Changes use the current schema. No existing catalogue records need a backfill.

## Recovery drill follow-up

The local database and private object store were recovered together in [the isolated #25 rehearsal](LOCAL_CATALOGUE_RECOVERY.md). A published dress, a later private edit, both original photos and an interrupted import survived the restore. A missing photo and same-length corruption each stopped recovery before the restored catalogue could be opened. Hosted backup retention, matching object copies, permissions and recovery duration still need a separate drill.

## Operator batch preparation follow-up

With 499 products and two new source posts, the old operator command reported a capacity failure after writing its first dress without an operation receipt. [#27](https://github.com/dharmeshprataps/rd-catalog-ops/issues/27) now checks editor access, source versions, live ordered media evidence, receipt identity and total capacity as part of the write. The five-statement transaction covers up to 20 new products. Resolving old source links uses one shop-scoped product lookup for the whole request. Replays read the original receipt and preserve later seller changes. An isolated D1 emulator exercised both 481 + 20 (rejected cleanly) and 480 + 20 (accepted with one receipt); hosted capacity/latency were not measured.

## Filtering saved posts across a shop

The #28 filter computes its matching IDs and count together before paginating. Only the returned posts receive a media lookup. Unfiltered clients retain their existing response. On 2,000 synthetic posts, 500 dresses and 200 matches, an initial SQLite plan scanned sources across shops and repeatedly searched a shop’s dresses. The final plan uses the shop’s sources index and looks up each candidate dress by its primary key. The measured local fixture took about 4 ms, compared with 494 ms on the first version. The matching count still requires checking each post in the selected shop.

SQLite alone accepted a long UUID pattern that the local D1 emulator rejected. Using two shorter pattern checks retained legacy link semantics, and a repeatable D1 integration test now exercises the actual filtered HTTP route. The exercise covers local adapter compatibility and query shape. Production tail latency remains unmeasured.

## Combining two private drafts

For #29, preview and commit both read the two dresses within the seller’s shop. The commit checks both product versions, shop version, editor membership, affected source versions, media eligibility and prior publication history again. A single database transaction updates the two drafts, ordered gallery, source associations, collection and featured placements, and command receipt. A deliberately failed receipt write rolled back all preceding statements in SQLite. A dropped response after the commit was recovered with the same command. A later seller edit survived that replay. An isolated D1/R2 rehearsal also exercised the full merge.

The keeper’s existing gallery order and cover are authoritative, including an intentionally empty cover. The source query includes the implicit legacy link unless the seller explicitly removed it. Read costs grow with the shop’s saved posts and historical publication JSON. The operation limits each merge to 100 affected posts, 24 photos, 12 videos and 12 original Instagram URLs. Hosted latency and the recovery of browser-side command IDs after closing the tab remain unverified.

## Permission errors for catalogue writes

A read-only member attempting to create a dress received a version conflict and a suggestion to refresh. A second fixture demoted an editor between validation and commit and produced the same misleading response. In both cases the database had already prevented the write.

Issue #31 uses the existing owner/editor policy at the entry to each catalogue write and preserves the membership predicate inside its transaction. If the guarded write does not commit, the service checks current membership before reporting a conflict. A viewer receives 403, a removed member receives 404, and an editor racing a data change still receives 409. The review covered shop settings, product and collection changes, themes, publication and restoring a revision. Uploads, source corrections and import commands already have separate edit gates.

Local integration tests cover the nine catalogue mutations, read-only access and an edit interrupted by demotion. The packaged handler on disposable D1 preserved the product list and shop version. The browser suite now requires the exact permission error alongside its mobile and desktop no-write checks. Hosted permission behavior for a real signed-in customer account was not exercised.

## Comparing saved and published dress lists

The #32 comparison reads the current publication pointer, revision, signed-in membership and active product cover eligibility in one SQLite/D1 statement. The outer shop read supplies an expected version and publication pointer. If either moved before the projection read, it returns a retryable conflict. A fresh read sees a withdrawn cover even if the shop version did not advance. An unreadable current snapshot produces a service error. Restoring an earlier revision changes the comparison baseline to the dresses customers then see.

A disposable SQLite shop with 500 products and 18,000 gallery associations returned 250 additions and 250 removals. Its projection was 86,402 bytes, including escaped synthetic titles. The planner looked up active products by shop and status and each cover by the product/media and asset indexes. It still parses the current publication’s stored JSON and sorts its product positions. Hosted latency remains unmeasured. Local D1 verified the resulting lists against a subsequent explicit publication and a rollback.

## Per-dress activity over the last 30 days

Issue #33 returns shop totals and at most five dress rows from the same statement, membership check and inclusive date bounds. It groups existing events once, excludes page views from dress ranking, and orders by WhatsApp taps, then dress opens, then product ID. Each row uses a title from the current publication or the most recent qualifying event’s same-shop publication. Damaged publication metadata does not discard valid activity counts or expose event/session records. The report carries an unknown publication status if it cannot establish whether a dress is still visible.

On SQLite and local workerd/D1, a fixture of 300,000 events (10,000 per day across 500 dresses) returned 75,000 for each shop metric and identical top-five results. The plan used one indexed shop/time event scan. The totals and rows were 863 bytes. One measured local read including EXPLAIN took 168 ms on SQLite and 186 ms on local D1. Production latency remains unmeasured. The browser test for #34 found that inline Reel plays were previously rejected because the tile supplied no dress ID. Those lost events are absent from historical counts.

## Acceptance of published dress activity

The #34 browser journey played an actual clip shared by two dresses. The existing API excluded signed-in members and deduplicated repeat anonymous playback for each dress. Private preview emitted no event. Inline plays rejected before this fix have no stored record to backfill.

A separate synthetic interleaving exposed a gap between checking event eligibility and inserting its row. When the active publication changed or the visitor became a member between these operations, one event was accepted using the previous state. [Issue #35](https://github.com/dharmeshprataps/rd-catalog-ops/issues/35) tracks making that decision at write time and verifying it on SQLite and local D1. SQLite serializes writes, but separate statements need an appropriate transaction boundary to see a consistent state. [SQLite isolation documentation](https://www.sqlite.org/isolation.html)
