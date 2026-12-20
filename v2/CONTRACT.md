# V2 application contract

This is a new application inside the same repository. `/v2` and `/api/v2` use only `v2_` tables and v2 sessions. V1 remains independently available.

- API errors: `{error:{code,message}}`; shared helpers live in `server/core.mjs`.
- Signup is email/password; account, first shop, membership and default theme are one transaction.
- Shop access is solely explicit membership. Every private route includes the shop ID.
- Assets contain immutable hashes, provenance, parent/source references and persistent quality results. Videos wait for full worker decoding before becoming ready.
- Products and appearance settings are private drafts. Publishing writes one immutable public snapshot; failed or concurrent publishing cannot expose partial changes.
- All public media must be referenced by the current publication. Seller media additionally requires membership.
- Instagram is an intake adapter. Cloud jobs own status, leases and results; the worker does not create a second local job authority.
- No model generation, virtual try-on, shopper-photo uploads, inventory or checkout.

## Web and API routes

Seller: `/v2`, `/v2/seller`, `/v2/seller/:slug`. Public shop: `/v2/s/:slug`. Static application assets: `/v2/assets/*`.

The seller onboarding directory is a read-only `GET /api/v2/shops/onboarding-directory?page=1`. It returns `{shops:[{id,slug,name,role}],page,totalPages,totalShops}` for the current account. Each page contains at most three explicit memberships, ordered by shop name, slug and ID. An empty list uses page 1. A page past the end resolves to the last available page. Cards read saved setup through the existing shop-scoped onboarding route. The optional `shopSlug` on `GET /api/v2/session` includes an explicitly assigned deep-linked shop in the switcher even when it falls outside the default list.

Authentication: POST `/api/v2/auth/signup`, `/login`, `/logout`; GET `/api/v2/session`.

A photo entry in a product gallery accepts optional `altText` (trimmed, at most 250 characters). On a retained product–asset association, omitting the field preserves the existing description and an explicit empty string clears it. Other products using the same original have independent descriptions. Draft and published reads use their own revisions, including on rollback. Historical photos without text keep a positional fallback in the storefront.

Authenticated `GET /api/v2/shops/:shopId/assets?includeUsage=1` includes `productUsage` on each saved original. Each entry contains the ID, title and status of a draft or active dress using the original in its gallery. An empty list indicates no current product. A missing field indicates unknown usage. Public media and storefront responses do not expose private usage.

In a batch upload, each file gets a separate server acknowledgement. A lost response can be retried with the same bytes in the same shop. The browser retains outstanding file handles only in the current view. The private asset list excludes unfinished storage reservations and includes saved videos awaiting validation. New gallery attachments require an explicit product save.

A signed-in member's shop details include `shop.membershipRole`. A viewer can read saved shop data. Seller media uploads and Instagram import creation, cancellation and retry require an owner or editor of that specific shop. A viewer receives HTTP 403 (`shop_edit_forbidden`), and a removed membership receives HTTP 404. The operator's leased media and import processing uses its existing authorization.

Private resources: `/api/v2/shops/:shopId`, `/products`, `/assets`, `/collections`, `/theme`, `/preview`, `/readiness`, `/onboarding`, `/publish`, `/publications`, `/imports`, `/sources`, `/insights`.

Readiness is a read-only, membership-scoped projection of the saved draft. It uses the same predicate as publication and returns corrective actions, the checked draft version, publication permission and optional video counts. It is not a reservation or permission grant: publication still checks current versions, membership and media atomically. Readiness is never included in the customer snapshot.

Onboarding is a read-only membership/version-scoped projection of saved media, sources, products, Instagram job progress and shared publication readiness. It returns contact/content/product/publish steps, role permissions and existing-tool actions. It performs no job creation, completion acknowledgement or publication. Optional measurements and appearance create no new publishing requirements. A failed read returns an error, never invented zero progress.

Products expose `measurements: {unit,status,values,notes,notesSource}`. Units are `in`/`cm`; numeric status is `unconfirmed`/`estimated`/`confirmed`; six nullable values are `bust`, `waist`, `hips`, `blouseLength`, `skirtLength`, `dupattaLength`. `notesSource` independently labels qualitative text as `inferred`/`seller`. Physical numbers are never inferred by the backend. Strict fields, finite numeric bounds and plain text are validated. The sidecar row has the product foreign key and uses the same atomic shop/product mutation fence. Omitted PATCH measurements remain intact, including during source re-import/attachment. Publications snapshot measurements and rollback restores only that revision; older snapshots normalize unknown values without reading a current private sidecar.

Public reads: `/api/v2/storefront/:slug`, `/api/v2/media/:assetId`. Public metrics accept a bounded event allowlist and never claim WhatsApp taps are sales.

Operator job routes require the existing private operator credential and a per-job lease for every job write. Credentials are never passed to the seller browser.

## Appearance

The schema in `server/config.mjs` supports boutique/editorial/minimal layouts, rose/sand/ink/sage palettes, serif/sans fonts, 1–3 columns, portrait/square media, contain/cover fit, a headline, subheading, featured products and ordered supported sections. Logo and hero are shop-owned asset references.

## Job and source projection

Import jobs expose `{id,kind,status,stage,progress,error,createdAt,updatedAt}`. Sources expose original links and validated assets, independently of whether a product was created. Profile intake defaults to 30 accessible posts, maximum 100, in profile order.

A member can page through saved sources with GET `/api/v2/shops/:shopId/sources?limit=25`. Pass the returned opaque `pageInfo.nextCursor` with the same limit to read the next page. Sources are ordered by creation time and ID. On a paged response, `summary.totalCaptured` counts all saved posts in that shop. Media and usable-post counts describe the returned page. A cursor belongs to its shop. A removed or changed boundary returns HTTP 409 (`source_cursor_stale`), allowing the seller to return to the first page. Unqualified reads retain the existing first-100 response. Browsing stored pages creates no import jobs.

Add `link=unlinked` to page only posts with no surviving same-shop product relationship. `summary.totalMatching` counts matching posts in the whole shop before pagination; `totalCaptured` always counts all saved posts. Counts and link eligibility use the same database snapshot. Gallery readiness can change independently. Filtered cursors are valid only with the same shop and filter. Previously issued unfiltered cursors still work. A post that becomes linked can still serve as a seek boundary, but a deleted or reordered boundary remains stale.

Sources expose an integer `version` and validated same-shop `productIds` and `products: [{id,title,status}]`. Seller-owned relationships persist in `v2_sources.metadata_json.productIds`, with the legacy source-ID product fallback until an explicit correction makes the saved list authoritative. Worker re-import cannot replace these relationships. IDs are resolved against actual products in the source shop before projection or use.

POST `/sources/:sourceId/photo` accepts `{assetId,expectedSourceVersion,confirmed:true}` from an owner or editor. It adds a ready photo to a saved post that lacks a usable photo. An exact retry can return the recorded assignment. The response contains `source` and `reused`. The source projection marks the selected photo with `suppliedPhoto.assetId`, `provenance: 'seller_selected'` and `selectedAt`. The underlying asset retains its original provenance. This action changes the source association only. Dress galleries and published website revisions are managed separately.

POST `/sources/:sourceId/attach` accepts `{productId,expectedVersion}` for an owner/editor. One atomic batch fences current shop, product and source versions, membership and ready source media; it appends missing media and the original link without replacing seller facts, cover or existing order. Existing gallery/Reel limits apply. A stored pair is an idempotent receipt, so retries do not restore later seller removals. Multiple explicit product links are allowed up to twenty; the legacy whole-post request to `POST /sources/:sourceId/product` opens the sole linked product, rejects ambiguity, or creates a new private draft only for an unlinked photo source. Neither operation publishes. Seller review remains necessary when a post contains several garments.

For a specific selection, the same route accepts `{productId,expectedVersion,expectedSourceVersion,assetIds,requestId}`. Supply 1–36 distinct IDs from the post and a fresh UUID for the seller’s deliberate save. The backend resolves file order from the source, applies the existing gallery limits and appends only missing files. The source response provides ordered IDs in `mediaOrder`; the file data are in `photos` and `videos`. A receipt binds the request ID to its shop, source, destination, versions and selected set in the same transaction. An identical retry returns the current product and `reused:true`. Reusing the ID with different inputs conflicts. A new deliberate selection can add files to an already-linked dress. If all selected files, the source link and its URL are already present, the backend records the receipt without advancing any catalogue version. Neither retrying nor reading this receipt re-applies removed media. Legacy whole-post requests retain their source/product-pair retry behavior.


To create a distinct private dress from a selection, send `POST /sources/:sourceId/product` with `{title,expectedSourceVersion,assetIds,coverAssetId,requestId}`. The seller selects one ready photo from those IDs as the cover. The gallery retains the original post order, including videos, regardless of tap order. A new deliberate save can create another draft from the same source. The source relationship, original permalink, selected gallery, chosen cover, product and receipt are committed together. Reuse the original UUID and payload after an uncertain response. A successful replay reads the current draft without undoing intervening seller edits. Changing a selected file, cover, title, source or version while reusing that UUID conflicts. Whole-post callers continue to use their original request shape.

POST `/sources/:sourceId/correct` accepts `{fromProductId,toProductId,expectedSourceVersion}`. A null destination removes one association. A product ID moves that association to a product in the same shop in one operation. The owner/editor response contains `{source:{id,version,productIds},reused}`. A conflict requires reloading the current links. The command edits the saved post’s product relationships. Gallery files, covers, product Reel URLs and public revisions are managed separately.

For an unlinked post that has been explicitly corrected, creating another product requires its current `expectedSourceVersion` and produces a separate draft. Adding a new association through `/attach` after a correction also requires the current source version alongside the target product version. Reload the source list before making a new choice. Replaying a capture or preparing a preview cannot restore the seller’s removed association.

## Shop addresses

A shop address is 3–64 lowercase ASCII letters, digits and interior hyphens. Repeated interior hyphens are significant: `studio--rose` and `studio-rose` identify different addresses. Signup, shop creation and migration accept the same range as Settings. The shared rule also applies to seller routes, storefront routes, product sharing and the published sample redirect. Changing the displayed brand retains the saved address. The address itself stays fixed after first publication.

A session requested for a specific address selects that exact assigned shop or returns `shop: null`. A session requested without an address keeps the account's default selection. Neither request changes memberships.

## Published collection links

`/v2/s/:shopAddress?collection=:collectionId` selects a collection by its stable ID in the current publication. Editing its title or slug preserves the link. Selection applies to product cards, featured pieces and Reels. A product opened within the edit retains its collection in browser history. Sharing an individual product or enquiring on WhatsApp still uses the canonical product URL.

An eligible collection contains a published product and the published theme enables the Products section. A seller can hide the collection selector while continuing to share individual edits. A removed, disabled, foreign or empty collection leads to an unavailable notice. Browser Back and an explicit browse action can return to the catalogue. Private preview uses local filters.

## Operator preparation from saved Instagram posts

The authenticated operator can prepare 1–20 distinct saved posts for a shop editor with `POST /api/v2/operator/bootstrap-preview`. The request contains the existing shop, account, request ID, and a source ID and title for each entry. Existing single-product links are reused in request order. Each newly created product uses the post’s ID and original URL, verified ready files, a photo cover and the existing active status. Customers see the product only after explicit publication.

Product creation, gallery order, source links, version changes and the request receipt commit in one database transaction. At the 500-product limit, only newly needed products count against capacity. If the selection cannot fit, the operation returns `product_limit` without saving any of it. A change to the shop, a source or its eligible media during preparation can return a conflict. Repeating the original request after an uncertain response retrieves its recorded result, including for legacy receipts. Reusing its ID for a different request returns a conflict. A replay does not reapply a seller’s later edits or reconnect a removed link.
