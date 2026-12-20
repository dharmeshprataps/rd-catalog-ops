# Existing product media: Cycle 4 design evidence

Checked 20 December 2026 using fresh reads through the approved local Firecrawl service. Both documents returned HTTP 200, complete readable content and no incomplete-content warnings. No account interaction, seller outreach or hosted-provider fallback was used.

- [Shopify: adding product media](https://help.shopify.com/en/manual/products/product-media/add-media) describes adding media to an existing product from uploaded or existing files, managing media order and choosing the main media item. It also distinguishes removing a file from a product from deleting the stored file, and advises checking whether an upload already succeeded before repeating it.
- [Shopify: product media](https://help.shopify.com/en/manual/products/product-media) explains mixed image/video product media and a shared file library across products.

These are interaction precedents, not proof of Instagram retailers' demand for our product. They do not establish that Shopify offers our Instagram source grouping, that it preserves every seller field during imports, or that our implementation matches its internal behavior.

## Application decision

Allow a seller to add usable saved media from an Instagram post to a chosen existing product. Keep its title, price, sizes, availability, status, chosen cover and existing media order intact. Append only missing files and the original post link. Show the saved files before the seller chooses a target, then open the product editor for review. No automatic garment identity is inferred.

The backend already stores source-to-product IDs in source metadata. Extend and validate that relationship rather than merely copying media. A persisted same-source/product relationship acts as an idempotent receipt: retrying or re-importing must not create a duplicate product or restore media the seller later removed. Multiple product links are explicit seller choices; an ambiguous post must not silently create or choose another product.

## Acceptance and limits

Check exact-shop membership, current product/source versions, ready source media, gallery/link limits, duplicate calls and racing edits. New attachments must remain private until the next seller publication. Source relationship projections must resolve only products that actually belong to the same shop.

The first version adds the post's usable saved files together. A seller must review whether those files belong to the chosen garment and may remove attachments in the editor. It is not automatic multi-garment segmentation or a destructive product merge. Later grouping/split work should make that correction easier and measure whether it saves real seller effort; this cycle collected no seller-time or willingness-to-pay results.
