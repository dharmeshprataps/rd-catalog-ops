# Seller onboarding: audit and next delivery

Checked: 20 December 2026, Asia/Kolkata. Code baseline: `65e9431`. Read-only audit of the sprint journal and v2 account, Collection, Imports, Media, Website and publication-readiness flows. Root's separate WhatsApp/measurements work may change individual fields after this baseline.

## Recommended next delivery

Add a small **Get your shop ready** overview to the existing Collection landing page. Show the next useful action and a few saved-state facts, and route every action to the tools already shipped. Avoid a new mandatory wizard or a sixth bottom-navigation item for this first delivery.

Progress should survive sign-out and device changes because it is derived from the shop's database records. A tick in browser storage or a visit to a page must not establish completion. Existing publication readiness remains the authoritative rule for whether the seller can publish.

This recommendation is an inference from the audit and interaction precedents below. No retailer was contacted, and this pass did not measure onboarding success or willingness to pay.

## Official interaction precedents

| Source, accessed 20 December 2026 | Direct observation | Applicable lesson |
| --- | --- | --- |
| [Shopify initial setup](https://help.shopify.com/en/manual/intro-to-shopify/initial-setup) | Signup opens the admin; an industry questionnaire is optional. Setup guidance is organised into task checklists and separates business details, products/design and launch preparation. | Offer guidance without making sellers finish a long form before using their content. |
| [Storelink store creation](https://store.link/help/article/1129-how-to-create-your-online-store-using-store-link) | Its guide walks through store details and a first product, then lands on a dashboard with a setup checklist and store link. Some commerce configuration can be skipped. It explicitly supports a listing/catalogue product type. | A continuing dashboard can make unfinished work visible. Copy the guidance pattern, not its out-of-scope payment/shipping steps or automatic sample products. |
| [WhatsApp Business getting started](https://whatsappbusiness.com/products/business-app-get-started/) | The instructions distinguish entering/confirming a phone number from building a business profile with the business name and image. | Contact and identity are separate tasks. Our format validation must not be labelled verification of WhatsApp ownership or message delivery. |

All three pages were read freshly through local Firecrawl: three completed, zero failed/incomplete, no truncated documents, HTTP 200 and no content-readiness warnings. These are documented interaction patterns, not independent evidence that a particular setup sequence improves retention.

## Code-confirmed friction and reuse points

| Situation | Current behaviour / relevant file | Small improvement |
| --- | --- | --- |
| New signup | [auth.mjs](../../v2/server/auth.mjs), `signup()` creates account, default shop, membership and theme atomically. [seller.mjs](../../v2/web/seller.mjs) then starts in Collection. | Retain the atomic signup. Prompt review of the saved default shop name instead of claiming it is seller-confirmed branding. |
| Account without a shop | `startSeller()` falls into `renderAccessError()`. With zero memberships, it offers invitation guidance and another-account sign-in but no visible shop-creation route. `createShop()` and `POST /api/v2/shops` already exist. | Add an explicit **Create my own shop** recovery path. A foreign shop URL must never be claimed or silently replaced by a new shop. |
| No media | [products.mjs](../../v2/web/products.mjs) has an empty-state Add product action; [workspace.mjs](../../v2/web/workspace.mjs) has separate upload/import pages. | Offer two understandable routes: upload original photos/videos or bring in Instagram content. Neither starts work automatically. |
| Content already imported | Imports exposes saved sources, product creation and safe attachment to an existing product. Source counts and import recovery are already backend-owned. | Recommend **Review saved content** or **Create your first product**, rather than asking for the profile or another import again. |
| Draft versus ready product | A file or source can exist without a product; a draft product can exist without being eligible for publication. | Show separate counts/statuses for saved content, products and publication readiness. Do not imply that ten saved posts are ten ready products. |
| Contact | `renderSettings()` owns the WhatsApp field. The readiness action already focuses it. | Reuse that action. Never copy the temporary sample destination into every new seller's shop. |
| Appearance and preview | [website.mjs](../../v2/web/website.mjs) owns appearance; `context.preview()` renders the saved draft privately. Logo/hero are optional unless selected and invalid. | Make **Review website** easy to find without requiring logo uploads or theme changes. Opening a preview alone is not evidence that the seller reviewed it. |
| Publication | [server/readiness.mjs](../../v2/server/readiness.mjs), [web/readiness.mjs](../../v2/web/readiness.mjs) and `seller.mjs` already share a checked draft version, corrective actions and the publish path. | Reuse these checks and controls. Do not add a second checklist with different rules or publish implicitly during onboarding. |

## A bounded backend-owned overview

Return a membership-scoped, read-only overview assembled from existing persisted records and readiness. Suggested facts are: shop identity, ready-photo count, usable-source count, product/draft/ready counts, active import summary, publication status and the checked draft version. A narrow projection should not expose unrelated shops or copy full captions, media payloads or private publication data into a public route.

Choose the next action from actual state:

1. **No shop:** explicit create-shop or invitation/account recovery; preserve the requested shop context.
2. **No usable photo/source:** upload originals or open Imports. If a job is active, open its existing progress instead of submitting it again.
3. **Usable content, no product:** create/review a product from the library or saved source through existing commands.
4. **Products exist, none ready:** open the relevant draft; preserve its title, chosen cover and seller facts.
5. **Publication has blockers:** use readiness's corrective actions for contact, titles/covers or invalid selected branding.
6. **Ready but unpublished:** offer private preview and the existing explicit Publish action.
7. **Published:** show the last public version and its link; explain that later saved changes need another publication.

Required checks must be able to become incomplete again after a product is archived or media becomes unavailable. Historical publication is separate from current draft readiness. Optional branding, Instagram connection and seller-supplied measurements should not become invented requirements for a first photo catalogue.

An initial version needs no separate table of completion flags: the persisted domain state supplies progress. If a future design needs a genuine “reviewed this preview” acknowledgement or dismissal, persist only that non-derivable choice, scoped to the shop/account and checked draft version. Do not infer it from a page visit, and do not put it into customer analytics as a buyer event.

## Acceptance and failure cases

- A fresh email/password signup opens its own empty shop with a useful next action. Reload/login produces the same saved-state overview without local-storage completion flags.
- A zero-membership account can deliberately create one owned shop through the existing API. Double taps and ambiguous responses must be reconciled before repeating creation; a foreign URL or unverified email never grants ownership.
- Existing media, saved sources and products advance the suggested step without another upload, duplicate import or overwritten seller correction. Worker-offline and partial-failure states use the existing queue/recovery UI.
- An uploaded video still processing does not count as a ready photo cover. Pending optional video does not block an otherwise valid photo publication.
- Invalid contact data leads to the exact Settings field. A valid-format number is described accurately; a test chat link does not prove ownership, delivery or a sale.
- Empty/default branding has honest guidance. Private preview, draft measurement edits and source details remain unavailable to signed-out visitors and other shops.
- Save, return, archive a product, withdraw a cover, switch shops and log out: progress refreshes from the correct backend state. A late response from the previous shop cannot redraw the new shop's dashboard.
- A failed/503 or conflicted/409 overview request shows retry, not fabricated zero counts or a green completion state. Unsaved changes retain the existing leave/save behaviour.
- Clicking setup actions reuses existing product editors, source attachment, Imports recovery, preview and publication. Opening the overview performs no intake, mutation or publication.
- Publication still checks current membership, media and draft version server-side. A viewer can inspect progress but is not offered an action their role cannot perform. Verify the overview at 320/390/1440 pixels.

## Ranked next work and validation

**First:** the saved-state overview on Collection, using current readiness and existing destinations. **Second:** the explicit no-shop recovery path, with idempotent/reconciled creation. **Later:** versioned review acknowledgements, team onboarding and any operator-wide retailer dashboard.

Current permissions support a retailer's own assigned shops. A platform-wide onboarding admin view would need explicit operator authorisation and a separate aggregate projection; the Mac worker secret must never enter the seller browser.

Measure time/actions to the first correct product, first private preview and first deliberate publication, plus help required and failures recovered. Record observational results from a permitted walkthrough before claiming improved onboarding. No new customer interviews, live accounts, catalogue mutations, commits or deployments were performed in this research task.
