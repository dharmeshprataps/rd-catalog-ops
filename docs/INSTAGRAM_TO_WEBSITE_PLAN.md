# Instagram-to-website rebuild plan

Updated: 2026-11-20. This is the current product scope for the rebuild. It supersedes earlier plans that included model-image generation or shopper try-on. Historical implementation notes describe existing code, not requirements for this release.

## Product promise

A seller turns their Instagram content and uploaded media into an organised mobile website, manages its products and appearance, and receives product-specific WhatsApp enquiries.

The product has two equally important surfaces: the customer website and the seller workspace. AI organises and describes existing content; it does not generate garment or model images.

## Included in this release

### Customer website

- A mobile-first shop with seller branding, collections and product-specific links.
- Product galleries containing original photos and real video frames.
- Native playback for saved, verified videos. An original Instagram link remains available when a video cannot be saved or played.
- Seller-confirmed selling details, optional prices or a seller-selected price-on-request label, and a WhatsApp enquiry containing the product context.
- A shared, tested frontend that reads published shop data and appearance settings from the backend.

### Seller workspace

The navigation is Collection, Media, Website, Imports and Shop settings.

- Simple email/password sign-in that opens the intended shop. Creating a shop or claiming a prepared shop grants membership transactionally.
- Create products from photos alone, uploaded videos, a Reel link or an Instagram profile import.
- Batch-upload photos and videos with progress, recoverable failures and explicit format/size limits.
- Add media to existing products, replace or remove attachments, choose a cover and reorder the gallery.
- Edit title, description, price, sizes, descriptive details and an availability label. Archive and restore products.
- Create collections, choose their covers, select featured products and control product ordering.
- Correct proposed AI grouping through merge/split actions. Re-imports preserve manual products, seller facts, chosen covers and uploaded media.
- Enter the WhatsApp number and Instagram handle in Shop settings.

### Website appearance editor

Sellers can change the look of their website from their phone:

1. Branding: logo, shop name, introduction and hero image.
2. Theme: a small set of layouts, readable colour palettes and font presets.
3. Product cards: supported grid density and image aspect/fit options; contain is the safe default for garment photos.
4. Home page: enable, hide and reorder supported sections such as hero, featured products, collections, latest arrivals, Reels and about/contact.
5. Merchandising: pick featured products, section covers and collection order.
6. Preview: see changes immediately in an owner-only phone/desktop preview using the same renderer as the customer site.
7. Publishing: save drafts, publish a consistent website revision, reset a preset or revert to a previous published revision.

Appearance is versioned backend data validated against a shared schema. The renderer supports those options; the backend does not send arbitrary HTML, CSS, executable components or generated per-shop source code. Appearance changes do not require a website code deployment.

Seller publication is a direct seller action. There is no separate studio approval gate. A failed publication preserves the previous live revision, and private previews never expose another shop's drafts.

### Instagram intake and product organisation

- Start with the first 30 accessible profile posts, including pinned posts, with an explicit option up to 100. These are profile-order posts, not engagement-ranked bestsellers.
- Save each source post, original URL and original media before analysis begins.
- Support several posts per product and several garment units per post.
- Suggest factual titles, visible descriptions, product groups and cover candidates with evidence and uncertainty. Seller-confirmed commercial facts take precedence.
- Keep usable content available if another post or processing stage fails.
- Show actionable results such as “12 posts saved; 9 have usable media; grouping paused.” A seller can create a product from usable saved media immediately.
- Resume a failed stage using its saved inputs. Reconcile ambiguous AI outcomes before starting another account-limited request.

### Outreach samples and insights

- Registering an outreach prospect creates or reuses a backend shop and prepares an unlisted sample without a seller account or studio approval.
- Claiming the sample adds membership to the same shop. A handle or unverified email alone is not ownership proof.
- Samples expose only their intended source/publication snapshot. Private seller drafts remain private.
- Track visits, product opens, Reel plays, WhatsApp taps and catalogue-health tasks. A WhatsApp tap is enquiry intent, not proof of a message or sale.
- Measure time to a correct, shareable product and the number of seller corrections needed.

## Architecture and records

Use one shared backend, database, object store and frontend application. Each shop is data, not a separate deployment. Customer reads never require Instagram access or the Mac to be online.

The cloud database owns job stages and their results. Workers lease bounded tasks and return outputs; local files are recoverable caches. Persist the following concepts explicitly:

- Account, session, shop, membership and invitation.
- Stable source posts and their capture history.
- Immutable original assets and derived frames/thumbnails, including parent hashes and transformation metadata.
- Persisted quality outcomes and eligibility for display.
- Evidence-backed garment observations and source-to-product relationships.
- Seller-edited products, galleries and collections.
- Draft appearance configuration and published website revisions.
- Stage jobs, attempts, leases and events.

## Media quality contract

Browser screenshots, sign-up interstitials, corrupt media and audio-only files cannot become garment covers or playable-video claims. Original media must be associated with the requested post. Derived frames retain their parent video hash, timestamp and decoder version.

The upload gate, stored quality result and every read projection enforce the same eligibility decision. Unknown or rejected media remains unavailable with its original link; it is never replaced by another garment. Decoding and transport checks are separate from garment visibility and cover suitability checks.

Re-imports and repairs cannot overwrite seller edits or attach another product's media. Original media is preserved; crop/focal-point changes are non-destructive derived assets.

## Delivery order and acceptance

1. **Accounts and manual catalogue:** sign in, reach the correct shop, create a photo-only product, attach a video, edit details and open the correct WhatsApp enquiry.
2. **Media and Instagram intake:** save originals, prove provenance, decode videos, display partial results and resume interrupted transfers without duplicates.
3. **Product organisation:** propose groups, choose covers, merge/split products and preserve corrections during re-import.
4. **Website editor:** change branding, choose a layout, reorder sections, preview privately, publish and revert. Reloading retains all saved settings and media.
5. **Outreach and operations:** prepare samples, claim the same shop securely, show truthful insights, worker health and targeted recovery.

Every milestone ends with a real mobile seller-to-customer journey. Regression fixtures include the Instagram popup, audio-only MP4, unrelated recommendation, several garments in one Reel, duplicate posts, lost invitation, interrupted upload, offline worker, AI timeout and seller edits made during an import. Visual checks inspect actual served content, in addition to transport and schema checks.

## Scope boundary

Model/mannequin image generation, shopper-photo uploads, virtual try-on, GPU hosting and generation-provider experiments are removed from this rebuild scope. Inventory quantities, checkout, payments and order management are also outside this catalogue MVP.

AI image analysis for filtering, grouping and evidence-backed descriptions remains included. Existing generation code is historical functionality; removing it from requirements does not imply that a live UI or endpoint has already been deleted.

## Migration

Keep the same project and existing shop links. Migrate shops, memberships, original links, clean media and seller-confirmed fields; mark unknown legacy provenance explicitly. Compare the new projections for pilot shops, switch them gradually, then retire duplicate legacy paths after parity. Keep one canonical shop identity throughout handover and migration.
