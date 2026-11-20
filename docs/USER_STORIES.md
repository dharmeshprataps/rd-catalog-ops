# User stories: Instagram-to-website catalogue

Current scope is defined in [the rebuild plan](INSTAGRAM_TO_WEBSITE_PLAN.md). The product includes the customer website and a mobile seller workspace with media and appearance editing. Model-image generation, shopper-photo uploads and virtual try-on are outside this release.

## Seller access and shop ownership

1. As a seller, I can sign in with email and password and land inside the correct shop.
2. As a new seller, I can create a shop and receive its membership in the same completed flow.
3. As an invited seller, I can claim a prepared shop without losing my invitation on refresh or creating a second shop.
4. As a seller managing more than one shop, I can switch explicitly between them while each shop's drafts and settings remain isolated.

## Add and organise content

5. As a seller, I can upload photos, videos, a Reel link or an Instagram profile, including photo-only product creation.
6. As a seller, I can add media to an existing product, choose its cover, reorder its gallery, and remove or replace attachments.
7. As a seller, I can see upload progress and retry an interrupted transfer without losing successful uploads or creating duplicates.
8. As a seller, I can see how many posts were saved, which have usable media, and which need a replacement source.
9. As a seller, I can create a product from usable saved media while automated grouping is paused.
10. As a seller, I can correct proposed product groups by splitting or merging them, including several garments shown in one Reel.
11. As a seller, I can re-import my profile while retaining manual products, uploaded media, selected covers, collections and confirmed facts.

## Product editing

12. As a seller, I can edit titles, descriptions, price or price-on-request, sizes, descriptive details and an availability label from my phone.
13. As a seller, I can distinguish AI observations from seller-confirmed facts and unknown information.
14. As a seller, I can arrange products into collections, choose collection covers, feature selected products and control their order.
15. As a seller, I can archive or restore products and deliberately publish changes to the customer website.

## Control the website's look

16. As a seller, I can set my logo, shop name, introduction and hero image.
17. As a seller, I can choose a supported layout, colour palette and font preset without editing code.
18. As a seller, I can choose supported product-card grid density and image aspect/fit settings while preserving original media.
19. As a seller, I can enable, hide and reorder supported home-page sections, including collections, featured products, Reels and about/contact.
20. As a seller, I can preview draft changes privately in phone and desktop views using the actual website renderer.
21. As a seller, I can save drafts, publish a consistent revision, reset a preset or revert to an earlier published appearance.
22. As a seller, I can reload or return on another device and find my saved media, content and appearance settings intact.

## Customer website and enquiries

23. As a buyer, I can browse a fast mobile shop with clear galleries, selling details, collections and product-specific links.
24. As a buyer, I can play saved verified Reels, with an original Instagram link when playback is unavailable.
25. As a buyer, I can open the configured seller's WhatsApp chat with the selected product's name and link included.
26. As a buyer, I see a clear unavailable state when media is missing, without another garment being substituted.

## Operator, handover and insights

27. As an operator, I can register a prospect and prepare an unlisted sample from accessible profile posts without a studio approval gate.
28. As an operator, I can grant the intended seller access to that same shop through a secure handover.
29. As an operator, I can inspect source provenance, quality results, job stages, worker health and failed-step recovery.
30. As a seller, I can see visits, product opens, Reel plays, WhatsApp taps and catalogue-health tasks, with test activity excluded.

## MVP acceptance criteria

- On a phone, a seller can sign in, find their shop, add a photo-only product and a video, select a cover, change the website's appearance, preview privately, publish and open a contextual WhatsApp enquiry from the customer site.
- Content and appearance changes are database records, so they survive reloads and require no per-shop code deployment.
- Private previews, drafts and uploads are inaccessible to other accounts.
- Publishing failures preserve the previous live revision; there is no separate studio approval process.
- Re-importing preserves the seller's corrections, manual media and appearance choices.
- Usable captured media survives later analysis failures; retries resume the failed stage without repeating uncertain AI work.
- Screenshot overlays, wrong-post media and audio-only files fail quality checks before display or playback claims.
- No commercial fact is presented as confirmed unless the seller has confirmed it. Unknown fields can be omitted rather than invented.
- Catalogue browsing and WhatsApp enquiries remain available while the importer or AI worker is offline.
- Model generation, shopper-photo uploads, virtual try-on, inventory quantities, payments and order management are outside this release.
