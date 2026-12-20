# Keeping shared dress links working during a catalogue handover

Research for issue #9, 20 December 2026. Local Firecrawl retrieved the official Shopify help page successfully.

## What the documentation establishes

Shopify lets merchants associate an old URL with a new destination and import or export a list of redirects. Its documentation warns that query strings can affect the result and that browsers and search engines cache permanent redirects. Shopify applies its built-in redirects to broken URLs and has product-visibility restrictions. These observations describe one platform’s routing behaviour. [Shopify’s URL redirect guidance](https://help.shopify.com/en/manual/online-store/menus-and-links/url-redirect)

## Decision for this catalogue

A customer who saved a link to one dress should reach that same dress after the retailer publishes a catalogue. Two dresses can appear in the same Reel, so the receipt for each garment records its old sample ID and its new same-shop product ID.

The main address continues serving the approved sample until the bound shop has a publication. Once published, the main address can temporarily redirect to the canonical storefront. The current public revision supplies only the aliases for its own published products. An old link to a withdrawn or unrecognised garment should open the collection with an unavailable-item message.

A temporary redirect with caching disabled supports the staged handover. Browser verification must exercise the incoming fragment, the canonical query-based product URL, refresh and history. A successful HTTP response alone cannot establish which dress the shopper sees.

## Minimum handover verification

| Case | Required result |
| --- | --- |
| Pilot still private | Existing public entry remains usable; no private product facts or gallery files appear. |
| One mapped garment published | Its old link opens that exact public product, including after a fresh signed-out load and refresh. Other private migrated garments remain unavailable. |
| Shared original post | Each old garment alias resolves to its own receipt/product, not the post's first product. |
| Unmapped, foreign or conflicting ID | No inferred match, cross-shop data or private fallback. |
| Product withdrawn or publication restored | The same old link follows the current public snapshot and reports unavailability when appropriate. |
| Existing browser state | Check old/new URLs, query parameters, fragments and Back/Forward; test fresh and previously used browser contexts for stale routing. |
