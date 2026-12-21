# Outreach catalogue preparation

For first contact, run `npm run outreach:intro -- @sellerhandle`. This drafts the shared public demo link, the first-month and renewal prices, and a question asking whether the seller wants their own preview. Add `--send-dm` only for an authorized recipient. Neither the intro draft nor the send queues an import. Existing personal-send receipts also suppress an unnecessary introduction.

After a positive reply, explicitly select personalised preparation. It creates or reuses a prospect and queues a 30-post import. A completed import produces an unlisted, read-only preview. No studio approval, seller account or owner email is needed to prepare the sample.

## Prepare a seller

```sh
npm run outreach:prepare -- @sellerhandle --seller-replied
```

The command accepts an Instagram handle or complete HTTPS profile URL. It returns the prospect ID, current state and preview link. The default prepares a draft for manual delivery. While preparation is pending, do not present the link as a finished catalogue.

To wait for completion and receive a suggested message containing the ready link:

```sh
npm run outreach:prepare -- @sellerhandle --seller-replied --wait
```

The wait is bounded to 60 minutes by default; `--wait-minutes 120` changes the bound. Timing out does not cancel the server job or restart its analysis. Use `--json` for structured output in an operator script.

```sh
npm run outreach:list
npm run outreach:status -- PROSPECT_ID
```

Re-running preparation for the same normalized handle returns its existing prospect and import, including terminal failures. It does not consume another analysis run. The command keeps a mode-600 local receipt under ignored `workspace/outreach/`.

## What “top 30” means

The importer uses the first 30 accessible posts in Instagram profile display order, including pinned posts. It does not sort by likes, sales, reach or engagement. Fewer than 30 posts may be accessible, some posts may not contain usable garments, and several posts can describe the same product. Products are visually grouped rather than equating 30 posts with 30 products.

## Queue and worker

The existing private `.env.bridge` provides the Site HTTPS origin and bridge secret. Check and start the outbound Mac importer:

```sh
npm run instagram:worker:check
npm run instagram:worker:start
```

One import is processed at a time. A bounded backlog can wait while the Mac is offline or the rolling daily analysis capacity is used. Removing shop approval does not remove account usage limits. The Mac must remain awake, with usable Instagram and ChatGPT sessions. Access challenges and account limits are reported rather than bypassed. A failed or uncertain analysis is not automatically repeated.

## Sharing and seller handover

The prospect link is an independent sample, with source attribution and unconfirmed commercial details. It has no checkout, seller WhatsApp messaging, customer-photo upload or try-on. The preview exposes only the completed prospect import's captured products and media; normal private seller drafts remain protected. Treat the unguessable read link as a share link.

Seller sign-up and confirmation of commercial facts can happen after the outreach conversation. Preparing a demo does not verify the seller's identity or grant them control of an existing shop. Never infer ownership from an Instagram handle alone.

For the pilot, the studio assists the retailer through handover on their phone:

1. Confirm the shop the retailer manages, their account email and the business WhatsApp number. Check for an existing workspace first.
2. Have them sign in to the intended shop or create their own private shop. An existing shop needs an appropriate membership. The seller sets their own password.
3. Reuse approved originals or import into the correct workspace. Review the first dress, gallery and cover in private preview together.
4. Have the retailer publish, open the customer link and inspect the dress-specific WhatsApp message and destination. The handover is complete when the retailer can add the next dress themselves.

## Trigger boundary

This is the first step of our outreach workflow, not an Instagram DM watcher. The operator reads the seller’s reply and starts preparation when they ask for a preview. Messages sent manually outside the workflow cannot automatically trigger preparation. Sending requires the explicit option described below.

## Send the ready draft to one named Instagram shop

Run `npm run outreach:prepare -- @sellerhandle --seller-replied --send-dm` on the Mac. The option waits for a ready catalogue, opens the named shop from the existing InstagramMediaQueue browser session, verifies its handle against the conversation header and submits the generated catalogue message. The Instagram session must belong to the intended sending account and use the English messaging controls. An unavailable Message button, a changed header, an existing draft or a login challenge stops delivery.

A private receipt under `workspace/outreach/dm/` prevents a repeat submission from this checkout. Preserve this directory across restarts. If submission is uncertain, inspect the conversation in Instagram. The command leaves the receipt in place rather than retrying a potentially delivered message. A submitted status means the web UI displayed the outgoing message; it does not confirm the seller received or read it. List, status and ordinary preparation continue to work without Instagram messaging.

### Local rule-based recommendation screening

Run `npm run outreach:discover -- --limit 50` to screen up to 50 distinct profiles with Indian location, lehenga and retail evidence in the dedicated InstagramMediaQueue browser session. Codex's in-app Instagram session is separate. Decisions are appended to the private workspace/outreach/recommendations.jsonl file. Irrelevant profiles do not count. Scrolling continues while the feed advances, and stops after five consecutive checks with the same last post. The summary counts inspected profiles and screened boutiques separately. Existing receipts and campaign CSV exclusions are respected.

With authorized outreach add `--send`. Add `--dismiss` for Instagram feedback after an exclusion or confirmed send. The command uses local Firecrawl keyword search, DOM controls and the fixed introduction; no language model is called. Boutique evidence may come from the profile or its own posts. Ordering instructions in the bio are optional. Use repeated `--handles HANDLE` options to recheck named prospects before feed discovery. Linked destinations and search results are checked for a merchant website. Unresolved website evidence stays for review. An unsuccessful local search is a hold. Neither a clean bio nor an empty search is sufficient. A social-only result set means no standalone site was found in that search. It cannot establish that none exists.

For campaigns targeting every confirmed boutique, add `--all-boutiques`. This skips website qualification while preserving recipient, prior-contact, and opt-out checks.

### Track seller replies

Run `python3 scripts/outreach-replies.py` to import confirmed sends and rebuild the private report at `workspace/outreach/reply-queue.md`. Run `node scripts/sync-outreach-replies.mjs` with the dedicated studio profile available to inspect contacted threads. Opening a thread may mark it read. Each distinct observed disposition is recorded in the local SQLite history. An unread badge alone does not establish a seller response. Unverified threads keep their previous observation and timestamp. To record a reviewed thread, pass `--handle HANDLE --status 'Reply needed' --summary 'Short paraphrase'` to the Python command. The sync does not send DMs.
