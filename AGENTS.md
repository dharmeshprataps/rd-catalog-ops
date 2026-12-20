# Catalogue and outreach workflow

When the user authorizes outreach to a named Instagram seller, prepare that seller's catalogue before drafting the first message:

1. Run `npm run outreach:prepare -- @HANDLE --wait --json` from this repository. This registers or reuses the prospect and imports the first 30 accessible profile posts, including pinned posts. It does not rank engagement or identify bestsellers.
2. If the status is still preparing, check the existing prospect with `outreach:status`. Do not start a second import or invent a finished link. A failed/interrupted account analysis must not be automatically resubmitted.
3. Include the ready, read-only preview link in the authorized outreach draft. State that it is a sample and that selling details await seller confirmation.
4. Send a message only when the user has authorized that recipient/channel. Preparing a prospect and generating draft text do not authorize sending. Default preparation only creates a draft. Use the explicit --send-dm option solely for a named recipient whose outreach the user authorized.

There is no per-shop studio approval for Instagram imports. Do not reintroduce an `INSTAGRAM_ALLOWED_SHOPS` gate. Authentication, shop ownership, bounded queues and account-capacity limits remain in force. Virtual try-on has its own separate configuration.

Prospect previews require no seller email or account claim. Do not create fake emails, claim a seller's identity, guess a WhatsApp number or publish inferred prices/stock/sizes. The prepared preview is separate from a seller-confirmed live shop. Keep private seller drafts and customer photos out of prospect previews.

Use the existing private `.env.bridge` and outbound Mac worker. Never print credentials, commit media or expose the Mac through a public port. No paid provider fallback. Manual Instagram DMs sent outside this workflow cannot be detected automatically.

## GitHub delivery tracking

The user requested issue-based tracking on 20 December 2026. Track each bounded research/build delivery in the existing private `dharmeshprataps/rd-catalog-ops` repository. Check for an existing matching issue before creating one, record acceptance and implementation/verification evidence, and link exact commits and deployments. Keep unfinished or blocked work open. Close as completed only after its applicable checks and delivery pass. Record retrospective issues honestly as backfills; do not imply they existed before implementation. Push finished source and documentation while keeping secrets, customer media and runtime caches out of Git. Use the authenticated local GitHub CLI if the connected GitHub app lacks access to this private repository.
