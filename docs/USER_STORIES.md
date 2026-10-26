# User stories

## Primary user: boutique owner / catalogue manager

### Intake

1. As a boutique owner, I want to send photos, reel frames, and basic garment information in one batch so I do not have to re-upload the same content across tools.
2. As a boutique owner, I want to see which submitted images are suitable for catalogue use and why some are rejected, so I can retake only the necessary photos.
3. As a boutique owner, I want a clear list of missing facts—price, size, fabric, work, colour, availability—so an AI system never invents sales-critical information.

### Product record

4. As a boutique owner, I want one structured record per garment with media, title, price, sizes, colours, fabric, work, measurements, availability, and delivery notes.
5. As a boutique owner, I want every AI-extracted fact marked as either `observed`, `seller-confirmed`, or `unknown`, so I know what can safely be published.
6. As a boutique owner, I want to edit all product information from my phone before it is shared with customers.
7. As a boutique owner, I want the original source photos retained alongside edited/generated assets, so I can verify a disputed design detail.

### Images

8. As a boutique owner, I want the system to select the strongest source image for each garment, so my catalogue does not look like a random Instagram feed.
9. As a boutique owner, I want an optional model image generated from a suitable mannequin image, so I can test a more editorial product presentation without a model shoot.
10. As a boutique owner, I want the system to flag visible AI drift in neckline, sleeves, dupatta placement, silhouette, embroidery, borders, or colours, so I do not accidentally publish a misleading image.
11. As a boutique owner, I want to approve or reject generated model images independently of the core catalogue entry, so a weak generation never blocks my listing.

### Selling and sharing

12. As a boutique owner, I want a ready-to-copy Instagram caption and WhatsApp product message, so I can publish faster.
13. As a boutique owner, I want a customer-facing product card with correct price, key details, photos, and a WhatsApp enquiry button, so buyers do not repeatedly ask for basics.
14. As a boutique owner, I want to export the product data and selected images to the commerce tool I already use, so I do not need to switch platforms.
15. As a boutique owner, I want to share a product-specific link rather than a giant unstructured catalogue, so a buyer arrives with the correct garment context.

## Operator user

16. As an operator, I want a queue showing new batches, missing seller facts, media-quality issues, and approval status, so I can process collections predictably.
17. As an operator, I want a structured QA checklist for garment fidelity, so acceptance is consistent across operators.
18. As an operator, I want the cost, model used, prompt version, source image, and output linked to every generated image, so I can diagnose poor outputs and control margin.
19. As an operator, I want to produce a preview before publishing anything, so sellers keep control of their catalogue.

## Customer / buyer user

20. As a buyer, I want to see clear photos, price, material/work, size guidance, and availability before I message the seller, so I can make a serious enquiry.
21. As a buyer, I want the WhatsApp enquiry to contain the product name/link automatically, so neither I nor the seller has to identify the garment from screenshots.

## MVP acceptance criteria

- A seller can submit one garment batch and receive a reviewable product card without learning a new ecommerce system.
- No sale-critical fact is shown as certain unless seller-confirmed.
- A generated model image is clearly an optional marketing asset and can be omitted without affecting the listing.
- The operator can process a 20-garment batch with an auditable source-to-output trail.
- The result can be handed to the seller as a usable product-card link and an export package even if no integration exists yet.
