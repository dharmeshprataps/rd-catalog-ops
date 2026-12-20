# Recovering a dress gallery after a partial upload

On 20 December 2026 the approved local Firecrawl service returned HTTP 200 and readable troubleshooting instructions from two official Shopify help pages.

Shopify tells merchants to check the product when an upload appears to fail because the file can already be there. Its troubleshooting guide distinguishes a file that cannot be read from one that reached the service and failed during conversion. This gives us a concrete test for issue #15. Let the backend save the second of three gallery photos, drop its response, and retry that file from the seller's phone. The result should be three distinct photos in the selected order with the seller's chosen cover. [Shopify product media troubleshooting](https://help.shopify.com/en/manual/products/product-media/add-media#troubleshoot-uploads)

Shopify also provides separate guidance for an upload that remains in processing, including checking the file library. For this catalogue, a received MP4 awaiting validation should appear as saved and processing. A corrupt original needs a replacement. On refresh, show the saved assets and allow the seller to reselect local files. These are proposed behaviours for our upload flow. The sources do not quantify how often Instagram retailers encounter the problem. [Shopify file management](https://help.shopify.com/en/manual/shopify-admin/productivity-tools/file-uploads)

## A separate opportunity for dress galleries

The same file-management guide documents merchant-entered alternative text. Our storefront currently reuses the product title for the enlarged gallery image. Choosing a thumbnail changes its source while the description stays the same. A seller who uploads a full-length view, a blouse back and a hem close-up cannot distinguish those views for shoppers who rely on text. [Shopify file details](https://help.shopify.com/en/manual/shopify-admin/productivity-tools/file-uploads)

A candidate follow-up is an optional description per product photo. Save it with the product's photo association so a reused original can have a different description on another dress. Check that reordering the gallery keeps descriptions with the correct photos and that private edits reach shoppers only after publication. A mobile acceptance test would switch between two labelled photos and verify that the enlarged image and its accessible description change together. The value for this seller cohort remains a hypothesis.
