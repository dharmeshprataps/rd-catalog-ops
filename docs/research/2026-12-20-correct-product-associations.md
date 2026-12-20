# Correcting a post linked to the wrong dress

Checked 20 December 2026 with the local Firecrawl service. Both official help pages returned HTTP 200.

## Observed behaviour

Shopify's mobile instructions let a seller deselect a manually assigned collection on the product page and save. Collections whose membership is determined by conditions have a separate exclusion workflow. [Shopify collection membership](https://help.shopify.com/en/manual/products/collections/create-collection#remove-a-product-from-a-collection-on-its-details-page)

A seller can remove media from a Shopify product while keeping the underlying file available elsewhere. Deleting the file is a separate operation in the file manager. [Shopify product media](https://help.shopify.com/en/manual/products/product-media/add-media)

## Application to this catalogue

A Reel can show two dresses. If it was filed under the wrong dress, an editor should be able to move just that association while preserving its connection to the second dress. A single database transaction makes moving a link recoverable when a phone loses its connection. A subsequent Instagram import must respect the seller's choice, including when the original dress ID was derived from the post.

Photos, covers and Reel URLs already copied into a dress are separate saved choices. Show the original and destination product titles and give the seller direct access to their galleries. The public catalogue continues to show the last explicit publication.

The sources document relationship and media editing on a retail platform. They do not measure seller demand for correcting Instagram imports. Our acceptance test uses synthetic posts and compares the public catalogue and both product records before and after correction.
