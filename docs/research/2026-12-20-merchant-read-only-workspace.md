# Merchant teams: useful read access without edit controls

Checked: 20 December 2026, Asia/Kolkata. Bounded public research for existing issue #11. Prior onboarding and assigned-shop notes already require role-aware controls; the new evidence here is an official product/media permission breakdown.

## Official evidence

[Shopify's store-permissions help](https://help.shopify.com/en/manual/your-account/users/roles/permissions/store-permissions) documents a product-view permission separately from creating/editing products. The latter includes importing, publishing, sharing and archiving. Its Files permissions separately cover viewing, uploading, editing and deleting media. The guide describes how someone with product access but no new-file permissions can still see previews and reuse existing media while being unable to upload new files.

The [role-permissions overview](https://help.shopify.com/en/manual/your-account/users/roles/permissions) also distinguishes store-level permissions from organisation-level access. This supports treating a member's role in the selected shop as the relevant capability source, rather than assuming that account access grants access to every shop.

Both official pages were read freshly through the approved local Firecrawl service. They returned HTTP 200 without incomplete-content warnings; the detailed page passed explicit checks for its product and online-store sections. The old staff-permissions URL redirected to the current role-permissions overview. No account, retailer media or customer message was accessed.

## Concrete implication for our workspace

The source is a design precedent, not a requirement to copy Shopify's granular role system. Our existing owner/editor/viewer policy remains authoritative. The immediate improvement is to make a viewer's workspace useful for inspection while keeping mutation affordances consistent with its actual server-provided role.

| Task type | Suggested viewer experience under our existing policy |
| --- | --- |
| Read saved products and details | Show the real catalogue and clearly label read-only access. Do not present a product card as an editable form. |
| Inspect owned-shop media and processing | Keep permitted previews/status visible. Hide upload, replace and recovery actions that change state. |
| Review appearance and private preview | Provide the allowed saved preview/details, with a short explanation that an editor can make changes. |
| Inspect import results | Show saved sources and job status; do not offer start, resume, cancel, create-product or attach actions without edit capability. |
| View the published site or copy a public link | Retain reads already permitted by our policy, using actual published data. A public-link action does not imply edit or publication rights. |
| Edit, archive, save, restore or publish | Omit or disable these actions with clear role guidance; the backend must independently reject forged or stale writes. |

The frontend should use the selected shop's current capability data. If that data cannot be loaded, do not guess edit access. A membership change, role downgrade or shop switch must invalidate old edit controls and pending actions. A successful read must not be described as permission to perform every operation on that resource.

## Focused acceptance and limits

- Give one account editor access to shop A and viewer access to shop B. Switching shops must change both available actions and server write eligibility, without exposing another shop's records.
- A viewer can complete the permitted inspection/preview journey without repeatedly opening an edit dialog and receiving Save errors.
- Direct requests for catalogue edits, uploads, import mutations and publication remain denied regardless of hidden buttons. A role downgrade between opening a page and submitting a request is handled safely.
- Lookup errors show retry/read-only guidance. They must not display an empty catalogue, claim lost ownership or silently grant edit access.

This pass provides documented interaction evidence and proposed checks. It does not prove demand, a security review of our endpoints, production enforcement or physical-device usability. No code, accounts, publications, Git metadata or deployments changed.
