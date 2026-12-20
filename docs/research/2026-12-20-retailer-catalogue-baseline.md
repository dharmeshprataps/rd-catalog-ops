# Instagram retailer catalogue: first research baseline

Checked: 20 December 2026, Asia/Kolkata. This is the first research iteration of the requested 12-hour improvement cycle, not proof of product-market fit.

## Decision

Build around turning a seller's existing photos and Reels into correct, editable, shareable products with little repeated entry. A branded mobile website and a WhatsApp button already have established substitutes. The proposed advantage is the work saved between an existing Instagram post and a customer finding and enquiring about the right garment.

That advantage is a hypothesis. This pass used official product pages and the repository, not seller interviews, competitor accounts or measured buying behaviour. It does not establish that competitors lack Instagram intake or that retailers will pay for this workflow.

## Official-source observations

| Source | What the reviewed page establishes | Implication for this project |
| --- | --- | --- |
| [WhatsApp Business App](https://whatsappbusiness.com/products/business-app/) | WhatsApp presents its app as a small-business tool for customer conversations, product presentation, setting prices and sharing items. | The catalogue should help the seller continue a product-specific conversation. A generic contact button alone offers a weak distinction. |
| [Storelink](https://store.link/) | Storelink describes a Google Sheets-backed store: rows become products, sheet changes update the store, and the store can be shared from social profiles. It also promotes mobile presentation and product/category pages. | Re-entering product information is already a problem other vendors target. We need to measure whether reusing Instagram media reduces that work for our selected sellers. |
| [Dukaan](https://mydukaan.io/) | Dukaan advertises product catalogues with images, categories and variants, storefront themes, preview/publish controls and WhatsApp store-link sharing. Its broader offer also includes checkout and operations. | Product organisation and appearance controls are expected capabilities. The current catalogue-only scope can remain narrow while improving the path to a useful published collection. |
| [KartMojo](https://kartmojo.com/) | KartMojo explicitly addresses Instagram and WhatsApp sellers, describing branded mobile storefronts, an editor, catalogue-based chat assistance and catalogue imports from a store or spreadsheet. It also advertises stock, checkout and shipping. | “A website for Instagram sellers” is not an uncontested position. A narrower, demonstrable promise around existing-content reuse and seller control needs validation. |

These are vendor statements about their products. This report does not independently verify their performance, adoption, revenue claims or service availability. No pricing comparison was made.

Five known URLs were fetched through the approved local Firecrawl service with fresh reads, a maximum of two requests in flight and no hosted fallback. All returned HTTP 200, complete Markdown and no local incomplete-content warnings. Those checks establish retrieval completeness, not factual accuracy. The fifth URL, [Shopify Starter](https://www.shopify.com/starter), redirected to a generic [Shopify India trial page](https://www.shopify.com/in/free-trial-offer); it was excluded from Starter-specific comparisons. Search coverage was weak, so an empty search result was not used as evidence that a feature or competitor does not exist.

## Retailer jobs to test

The following are inferred jobs, not confirmed interview findings:

1. **“Show a customer the exact garment they asked about.”** Open a durable product link, show its photos and video together, and retain that product context in the WhatsApp enquiry.
2. **“Make my existing content useful without entering everything again.”** Start from saved posts, choose the correct cover, attach several relevant posts to one product and correct descriptions on a phone.
3. **“Keep the catalogue accurate as I post more.”** Re-import without duplicating products or replacing confirmed prices, selected covers and seller corrections.
4. **“Know what I must do to share the shop.”** Explain missing essentials and media processing clearly, with direct actions to resolve them.
5. **“Spend effort where customers show interest.”** Measure product opens and enquiry intent, while distinguishing those events from actual messages or sales.

The strongest initial segment to test is a retailer already posting original product media, handling enquiries personally and willing to confirm selling details. This is a proposed recruitment criterion, not a measured market size or a claim that all Instagram retailers behave this way.

## Current application: inspected baseline

The delivered `v2/README.md` and code already provide accounts and shop membership, photo/video products, galleries, collections, validated media, saved Instagram sources, a website editor, private previews, publication history and basic insights. These should be exercised before more capabilities are added.

- `v2/web/storefront.mjs` already builds product-specific WhatsApp URLs and reads `?product=ID` to open a matching product from the published snapshot. Deep-link opening exists.
- The inspected customer product interface and seller product cards lack obvious per-product Share/Copy actions. Opening a product card also does not establish a corresponding URL/history state. This is a discoverability and navigation opportunity, not a missing deep-link parser.
- `v2/web/workspace.mjs` exposes saved sources and creates a product from one source. The documented v2 release does not semantically group several posts into one garment. Proposed grouping and attachment work must preserve seller corrections.
- Publication checks already reject missing shop contact details and unsuitable covers. A visible readiness checklist could make these existing rules easier to complete before a failed publish attempt.

These statements came from code inspection on the cycle's starting revision (`ec2e942`), not a new end-to-end browser test. Later cycle changes should update their status rather than repeat them as current defects.

## Ranked implementation opportunities

| Priority | Opportunity | Why next | Acceptance evidence |
| --- | --- | --- | --- |
| P0 | Product Share/Copy actions with reliable URL/history behaviour | Small addition to an existing deep-link contract; directly supports a seller sending the right item. | Open a published product, copy/share, load the link in a fresh session, refresh, use Back/Forward and open the correct WhatsApp enquiry. Draft or unpublished products must not acquire public share controls. |
| P1 | Actionable catalogue readiness | Builds on existing validation and exposes the remaining steps in the seller's language. | Each failed prerequisite points to its relevant field/product; fixing it updates readiness; pending videos are explained accurately; private preview and publication remain separate. |
| P1 | Attach saved source media to an existing product | Tests whether repeated posts of the same garment are a meaningful seller burden without requiring paid AI calls. | Select a source and an owned product; merge intended attachments without duplicate media, changed seller facts or lost cover choices; retry remains safe. |
| P2 | A compact bulk review of imported sources | Could reduce phone work when many posts arrive together. | Select several clean sources, set provisional titles/covers, and save recoverably; do not guess prices, sizes or availability. Measure actions/time against the existing flow. |
| P2 | Product-level interest and catalogue-quality tasks | Helps prioritise maintenance after the basic content workflow is usable. | Show real published-product opens and WhatsApp taps alongside actionable missing-media/detail tasks. Exclude seller activity and do not label taps as completed sales. |

Do not copy the competitors' larger checkout, stock, shipping or automated-DM scope into this cycle. Improvements should demonstrate a better catalogue journey within the agreed boundary.

## Small seller-validation exercise

Before treating the hypotheses as demand, ask a willing retailer to perform the existing workflow and observe:

- “Show me how you currently answer a request for one product and send its photos/video.” Record steps and repeated information rather than suggest the desired answer.
- “Which of these posts show the same garment? Which show several garments?” Use a small set of the seller's permitted posts and preserve ambiguous cases.
- “Create three products from this content, change one price, choose a cover and share one product.” Record time, help needed and corrections.
- “Where would you expect to edit the website's look and WhatsApp number?” Observe navigation before explaining it.
- “Would you actually put this catalogue link in your bio or send it to a customer this week? What prevents that?” Compare the answer with whether they complete the action.
- “What do you use today, what does it cost you in effort, and what would make switching worthwhile?” Do not infer willingness to pay from praise or a hypothetical yes.

No seller was contacted during this pass. Outreach or interviews require an authorised recipient/channel workflow.

## Measurements for the next cycle

Track time to the first correct shareable product, seller actions per product, seller corrections per imported source, usable-source yield, repeated-import duplication and successful direct-link opens. Keep catalogue visits, product opens, video plays and WhatsApp taps as separate event types. If possible, compare the new flow with the same seller's current method; do not invent conversion rates, sales attribution or target results.

The immediate implementation recommendation is P0 sharing, followed by a measured seller walkthrough. The highest uncertainty is whether content organisation saves enough real retailer effort to become a repeatable paid service; adding more themes alone does not resolve it.
