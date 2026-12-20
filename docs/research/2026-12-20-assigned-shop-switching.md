# Assigned-shop switching on a phone

Checked: 20 December 2026, Asia/Kolkata. Bounded research for issue #10. The earlier [seller-onboarding note](2026-12-20-seller-onboarding.md) covered setup progress and shop-switch isolation, but did not include a sourced mobile multi-store navigation pattern. This note adds that evidence only.

## New official evidence

[Shopify's store-switcher help](https://help.shopify.com/en/manual/your-account/logging-in/store-switcher) describes the switcher in the desktop sidebar and in the Home header for a mobile browser. It offers recently accessed stores plus a searchable full list. In its mobile app, users tap the current store name to select another store; stores can be added to that app's store list. Additional dashboard links appear according to the user's existing organisation permissions.

The same guide describes stores associated with the user's Shopify accounts/email, and troubleshooting a missing store. This is not evidence that an unverified email can grant access in our application.

Fresh retrieval used the approved local Firecrawl service. The official page returned HTTP 200 and passed an explicit title/content check without incomplete-content warnings. No competitor account, retailer account or message was accessed. No public retailer example was needed for this narrow interaction question.

## Implications for our assigned-shop board

These are proposed design decisions, not proven retailer demand:

1. Make **Your shops** reachable from the active shop identity/header on a phone as well as from desktop navigation. Show the current shop's name clearly so the seller knows where an edit will apply.
2. List only shops returned through explicit account membership. Search/filter the assigned list; do not discover or claim shops by Instagram handle or matching an unverified email. A platform-wide operator board remains a separate permission scope.
3. Each card can show its shop name, role, saved setup progress and publication state, with **Open workspace** or a scoped next-step action. Avoid full captions, product facts or customer data in this summary.
4. Switch the selected shop context before applying a card's action. Reuse the existing shop workspace and onboarding action destinations; do not run the new shop's action through the previously selected shop ID.
5. Reuse unsaved-change protection, cancel stale requests and revalidate membership through the normal private API when opening a shop. An unavailable/revoked shop must not fall through to another shop. A failed summary request must not become zero progress or a completion claim.

Start with the assigned list and a clear current-shop control. Recent-store ranking is optional later work; the official precedent does not justify a new tracking system or an inferred preference during this bounded delivery.

## Verify before claiming completion

- At 320/390 pixels, the active shop identity and route to the assigned list remain visible and operable; the list/search also works at desktop width.
- Two owned/assigned shops show different saved progress. Opening each card and its corrective action changes only the intended shop.
- A viewer's role remains visible, and edit/publish controls follow the existing permissions.
- Declining an unsaved-change prompt keeps the original shop and form intact.
- A slow response from shop A cannot replace shop B after selection. Revoke access or return an error while loading and show a safe recovery state, without leaking another shop or silently selecting a fallback.

This pass adds interaction evidence and acceptance suggestions. It does not establish multi-store adoption, conversion improvement or physical-device test results. No application code, Git metadata, deployment or live shop data was changed.
