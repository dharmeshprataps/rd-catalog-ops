# Tell two photos of the same dress apart

On 20 December 2026 the local Firecrawl service retrieved the Shopify Help Center and MDN pages below. Both returned HTTP 200 with the relevant instructions.

Shopify lets a merchant select a particular product media item and write a short description. It explains that assistive technology can use this text to describe an image and that it can stand in for an image that fails to load. For a lehenga, the product title can identify the dress while the photo description explains what that particular view shows, such as the back of the blouse or the border at the hem. [Shopify product media descriptions](https://help.shopify.com/en/manual/products/product-media/add-alt-text)

MDN explains why a button that contains only an icon needs an accessible name describing its function. A gallery thumbnail is also a control. A practical application is to name its action and destination, for example “View photo 2 of 3, blouse back”, while the enlarged image carries “Blouse back” as its description. A seller who leaves the field blank can still use an ordinal to move between views. [MDN button accessibility](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button#icon_buttons)

For issue #16, verify a different description on each of two photos, switch thumbnails, and check the enlarged image and the control names. Reorder the photos and reuse the original in a second product to verify descriptions stay with the correct garment view. Merchant documentation supports the design pattern. We have yet to test how often this cohort writes descriptions or whether customers use them.

## A shorter route to the first product

In `v2/web/workspace.mjs`, the Media library opens the editor with one selected file via `initialMedia: [asset]`. The seller can already add more through the editor's media picker in `v2/web/products.mjs`. After uploading front, back and hem photos together, a seller must find the related files again. A distinct onboarding experiment is to let the seller select several ready originals in Media and tap “Create one product” to open a private, unsaved editor with those files. Let the seller confirm the cover and save. Check that cancelling creates no product and that switching shops clears the selection. Measure whether sellers use fewer taps to create their first multi-photo draft.
