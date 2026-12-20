# Browsing a shop’s saved Instagram posts

On 20 December 2026, the Mac’s local Firecrawl service retrieved the GOV.UK Design System’s pagination guidance (HTTP 200). It places navigation after the paginated content and recommends Previous and Next for navigating results. In Imports, selecting another page should read saved records. Retrying collection is a separate action with different consequences. The guidance informs this interaction; it provides no evidence of Instagram retailer demand. [GOV.UK pagination guidance](https://design-system.service.gov.uk/components/pagination/)

In the original catalogue implementation, the shop’s first 100 source rows and all of its media associations were fetched before the response was assembled. The correction and attachment dialogs also reloaded the first 100 rows to check a selected post. A paged card list alone would leave those dialogs unable to verify later posts. The acceptance case is to reach post 105, open its linked dress, then correct the link from that page while keeping the job list unchanged.

## Follow-up for a post without usable media

In the current Imports UI, a post with no usable original tells the seller to add a clean image. Its card provides no action to choose one. Uploading an original in Media can start a dress, but it does not give that dress the saved post association. This gap is visible in the code. How often it affects sellers has not been measured.

Shopify’s product media instructions, retrieved on 20 December 2026 through the same local service (HTTP 200), document choosing either a new upload or an existing media file. For a saved Instagram post, a similar choice should record that the seller supplied or selected the photo. That distinction matters when the post itself yielded no verified photo. [Shopify product media guide](https://help.shopify.com/en/manual/products/product-media/add-media)
