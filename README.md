# rd-catalog-ops

An operator-assisted catalogue service for Indian ethnicwear sellers who already sell through Instagram and WhatsApp.

This is **not** another generic link-in-bio storefront. The product begins with the work sellers do not have time to do: turn scattered Instagram posts, reel frames, mannequin photos, and product notes into accurate, ready-to-upload catalogue listings.

## Product thesis

Boutique sellers do not primarily lack a catalogue URL. They lack a fast, reliable way to turn raw content into a clean product catalogue without repeatedly writing descriptions, sorting media, answering basic questions, or creating a new shoot for every item.

The initial offer is a managed workflow:

1. Seller sends raw media and product facts.
2. An operator selects usable images and flags missing information.
3. The system creates a structured product listing and optional AI model visual.
4. Seller approves the factual details and media.
5. The listing is exported or published to the seller's existing commerce channel.

## What we will validate first

- Will boutique owners pay to transform old/new Instagram content into catalogue-ready product entries?
- What information is reliably extractable from images versus must be confirmed by the seller?
- Does an optional AI model image increase listing conversion enough to justify its cost and fidelity risk?
- Which destination matters first: WhatsApp Business catalogue, KartMojo/Shopify, a shareable product card, or a simple hosted catalogue?

## Non-goals for the first version

- Rebuilding Shopify, WhatsApp Business, or Linktree.
- Taking payments, owning inventory, or managing shipping.
- Claiming AI-created imagery is an exact photographic reproduction of embroidery or garment construction.

See [user stories](docs/USER_STORIES.md) and the [DeepSeek research brief](docs/DEEPSEEK_RESEARCH_BRIEF.md).

## Run the private demo

Requires Node.js 20 or later. The demo uses local reference photos and writes all copied media and rendered pages to ignored directories.

```bash
npm run demo
open dist/bridal-reference-demo/index.html
```

For a real seller batch, follow the [operator runbook](docs/OPERATOR_RUNBOOK.md). Do not commit seller media, phone numbers, catalogue exports, or any unapproved product claims.

## Run the operator console

The console is a local web app backed by the same private `workspace/batches` records used by the CLI. It lets an operator review a collection, record seller-confirmed facts, attach the original Instagram Reel, and approve a garment for export.

```bash
npm run dev
```

Open `http://127.0.0.1:4173`. The server intentionally binds only to your computer, and never publishes source media or seller data.
