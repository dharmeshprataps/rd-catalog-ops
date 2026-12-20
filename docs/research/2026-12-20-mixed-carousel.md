# One Instagram carousel can contain several dresses

## What the public pages show

On 20 December 2026 the Mac’s local Firecrawl service returned HTTP 200 for Shopify’s product-media guide and Lashkaraa’s Royal Blue Embroidered Brocade Lehenga page. Shopify lets merchants select individual existing files when editing a product. Lashkaraa groups four differently named image files under this one named dress. Both responses contained the expected page content. Those observations establish what the interfaces show. Neither page measures demand for splitting an Instagram carousel. [Shopify product media](https://help.shopify.com/en/manual/products/product-media/add-media) · [Lashkaraa dress gallery](https://www.lashkaraa.in/products/royal-blue-embroidered-brocade-lehenga)

## Catalogue decisions

Consider a synthetic post containing a front view of dress A, a video of A and a detail photo of dress B. An importer can know which files came from the post. The retailer knows which dress each view belongs to. Let the seller preview the destination and choose files before saving. Append them in source order, preserve the existing cover and original post link, and allow that same post to contribute a different selection to another dress. A delayed retry must respect a later decision to remove an image.

Attaching media to an existing dress addresses one half of first-time setup. Code inspection on 20 December found that the existing Create product action consumes the whole saved post and opens the already-linked dress on subsequent calls. A seller onboarding with two new dresses in a single carousel has to make them elsewhere first. A follow-up should let them start a private draft directly from a selection containing a clean photo, keep any earlier dress and source association, and use a separate deliberate action for the second dress. No automatic garment matching is implied.
