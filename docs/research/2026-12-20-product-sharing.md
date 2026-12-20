# Product sharing: interaction evidence and acceptance checks

Checked: 20 December 2026, Asia/Kolkata. Cycle 2 research, using only the approved local Firecrawl service. This is interaction research, not evidence of retailer demand or willingness to pay.

## Official help evidence

| Page read | Observed guidance | Relevant design lesson |
| --- | --- | --- |
| [WhatsApp: sharing products or services with customers](https://faq.whatsapp.com/501451005213099/?locale=en_US&cms_platform=android) | The Android instructions distinguish sharing the whole catalogue from sharing an individual item. From item details, the documented choices include forwarding through WhatsApp Business, sharing to Status, copying the item link and sharing through another app. | Keep **Share shop** and **Share product** distinct. Put a direct item action beside that product; provide a copy action as well as a share action. |
| [Shopify: product status and availability](https://help.shopify.com/en/manual/products/product-status) | Product status and publication to a sales channel are separate concepts. The page also explains that an unlisted product can remain reachable through its direct URL while being absent from ordinary discovery. | Treat link visibility and actual public access as separate from a seller's editable product state. In our snapshot model, base public sharing on the current published snapshot. This does not propose adding Shopify's unlisted status. |
| [Shopify: adding and updating products — preview](https://help.shopify.com/en/manual/products/add-update-products#preview-a-product) | The help gives separate desktop and mobile paths from a saved product to its online-store view, including a mobile menu action. | A seller should be able to open the relevant customer view from the product they are editing, without manually constructing its URL. Label private preview and public viewing clearly. |

All three source documents returned HTTP 200 with complete readable Markdown and `localContentCheck` reporting no incomplete-content reasons. The WhatsApp legacy help link first redirected to article `501451005213099` with a Kannada help-centre wrapper; a fresh read of the English URL cited above then passed explicit content checks for individual-item sharing and copying a link. No account interaction or messaging occurred. Retrieval checks do not independently validate how every current device behaves.

Local search returned no useful indexed hits for the narrow help queries; source discovery therefore followed the official websites' own links and known public help sections. A Storelink mobile-app guide was also inspected but did not describe product-share controls, so it supplies no sharing or offline claim here.

## Application decisions inferred from that evidence

- Keep **Share product** and **Copy product link** discoverable in customer product details and in the seller collection. Keep the shop-level link action for sharing the whole collection.
- Share the item's stable ID and its public title from the publication. Do not put private draft text or a later draft title into the share payload when the public snapshot differs.
- A seller's “Ready” state alone must not enable public sharing. Check whether the item is actually present in the current published snapshot; show a useful explanation when it is not.
- Native sharing is an enhancement. If unavailable or denied, retain a usable copy/manual-selection path. Cancelling a share sheet is not proof of failure and must not cause an automatic message or an unsolicited follow-up action.
- Keep the URL, visible product and browser Back/Forward behaviour consistent. Our starting implementation already reads `?product=ID` to open a published product; the new work should complete the actions and navigation around that contract.

These are our design requirements. The source pages do not specify the browser Web Share API, clipboard permissions, offline cache policy or our history semantics.

## Focused verification matrix

| Case | Required observation |
| --- | --- |
| Exact item vs shop | Sharing two different products yields different product URLs; sharing the shop yields the catalogue URL. A fresh signed-out session opens the intended published product. |
| Draft safety | An unpublished item has no enabled public share action. If its title changes after publication, the public share action still describes the version a customer can actually read. |
| Real phone share | A user tap opens the phone's share sheet where supported. Cancelling it does not report “sent” or trigger another channel. |
| Copy and fallback | Successful copy reports copied only after success. Permission denial or an unavailable clipboard offers a selectable URL and never a false copied message. |
| Navigation | Open A, close, open B, refresh, Back and Forward; each visible item matches the URL. Closing a direct-entry modal must not unexpectedly leave the shop. |
| Withdrawn or stale link | An unknown ID, or an item removed by a later publication, never reveals a draft or another shop's product. Present a clear available catalogue or unavailable-item state. |
| Offline or failed verification | A failed publication lookup cannot be treated as proof that a draft is public. No offline-browsing promise is made; communicate failure and allow a bounded retry. |
| WhatsApp enquiry | Its prepared text contains the correct public product title and link. Opening the destination is measured as enquiry intent, not a sent message or sale. |

Measure whether a seller can find and share the requested garment without help, how many actions it takes and whether a fresh recipient session reaches the right item. These are proposed validation measures; this research pass collected no seller results, conversion statistics or sales attribution.
