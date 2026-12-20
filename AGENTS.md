# Catalogue and outreach workflow

For first contact, use `npm run outreach:intro -- @HANDLE`. Show the shared public example, quote ₹99 for the first month and ₹149/month thereafter, and ask whether the seller wants a personalised preview. An introduction alone must not collect that seller’s posts.

When the seller requests a preview, use `npm run outreach:prepare -- @HANDLE --seller-replied --wait --json`. This registers or reuses their prospect and imports the first 30 accessible profile posts in display order, including pinned posts. Check pending work with `outreach:status` instead of starting a second import. Send only a ready preview and identify it as a sample. Assist the verified seller with the workspace handover.

Default operation drafts the message. Use `--send-dm` only when the user authorizes outreach to that recipient. Generating a draft does not authorize sending.

There is no per-shop studio approval for Instagram imports. Do not reintroduce an `INSTAGRAM_ALLOWED_SHOPS` gate. Authentication, shop ownership, bounded queues and account-capacity limits remain in force. Virtual try-on has its own separate configuration.

Prospect previews require no seller email or account claim. Do not create fake emails, claim a seller's identity, guess a WhatsApp number or publish inferred prices/stock/sizes. The prepared preview is separate from a seller-confirmed live shop. Keep private seller drafts and customer photos out of prospect previews.

Use the existing private `.env.bridge` and outbound Mac worker. Never print credentials, commit media or expose the Mac through a public port. No paid provider fallback. Manual Instagram DMs sent outside this workflow cannot be detected automatically.

## GitHub delivery tracking

The user requested issue-based tracking on 20 December 2026. Track each bounded research/build delivery in the existing private `dharmeshprataps/rd-catalog-ops` repository. Check for an existing matching issue before creating one, record acceptance and implementation/verification evidence, and link exact commits and deployments. Keep unfinished or blocked work open. Close as completed only after its applicable checks and delivery pass. Record retrospective issues honestly as backfills; do not imply they existed before implementation. Push finished source and documentation while keeping secrets, customer media and runtime caches out of Git. Use the authenticated local GitHub CLI if the connected GitHub app lacks access to this private repository.
