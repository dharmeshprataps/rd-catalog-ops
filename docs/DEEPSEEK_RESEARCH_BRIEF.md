# Research brief: Instagram-to-website conversion for sellers

## Current product scope

Follow [the rebuild plan](INSTAGRAM_TO_WEBSITE_PLAN.md) and [user stories](USER_STORIES.md). The product converts existing Instagram content and seller-uploaded photos/videos into a structured mobile catalogue website, with a seller portal for content management and appearance customisation.

Model-image generation, shopper-photo uploads, virtual try-on and GPU/provider experiments are outside this release. AI analysis remains limited to filtering existing media, observing visible details and proposing product groups/descriptions.

## Target customer and promise

Instagram-first fashion sellers who regularly publish products and use WhatsApp for enquiries. Initial examples are Indian ethnicwear boutiques. The promise is less repeated catalogue work: organise existing content, correct product details, control the website's look and share contextual WhatsApp enquiry links.

## Required research

1. Map relevant Instagram-to-storefront, catalogue, bio-link and WhatsApp catalogue tools using current primary sources.
2. Compare profile import, photo/video uploads, product galleries, Reel playback, grouping, seller corrections, mobile editing, branding/layout controls, custom links and WhatsApp handoff.
3. Distinguish accessible profile-order collection from unsupported promises about importing every post, engagement ranking or verified sales.
4. Identify seller pain and correction effort using published evidence or interviews; label inferences clearly.
5. Recommend a narrow pilot with one customer website and one seller workspace, not separate generated codebases per shop.
6. Propose useful bounded appearance controls, including branding, theme presets, section order, collections, covers and a real mobile preview.
7. Identify reliable intake/recovery choices, account/session dependencies, media quality checks and source-to-product provenance.
8. Define measures for time to a correct shareable product, seller correction count, activation, repeat use and enquiry intent.
9. Document current pricing and integrations only when directly supported by sources. Do not invent APIs or promise policy-dependent Instagram access.

## Product constraints

- Keep the architecture server/database first; the website reads saved published data and settings.
- Keep seller login simple: email/password with explicit shop membership and secure handover.
- Source posts, usable assets and products are separate concepts. A post can show several garments and a garment can appear in several posts.
- Only original media or verified decoded frames may become source images. Missing media produces an explicit unavailable state.
- The seller can upload photos/videos independently of Instagram and preserve their changes during re-imports.
- Appearance settings use supported presets and section types rendered by one shared frontend. No arbitrary generated HTML/CSS.
- AI observations carry evidence and uncertainty; seller-confirmed selling details take precedence.
- There is no studio approval gate for importing or preparing a sample. Publishing is the seller's direct action.
- Inventory quantities, checkout, payments and order management are outside the catalogue MVP.
- Preparing a sample or draft outreach text never sends a message.

## Deliverable

Return a sourced decision memo with a relevant competitor comparison, evidence-backed pain ranking, the smallest sellable pilot, essential user journeys/data model, a staged implementation plan and measurable success/stop criteria. Keep model generation and virtual try-on out of the proposal.
