# Operator runbook

## Safety rule

Never turn an image-only inference into a product claim. Colour, garment silhouette, and visible motif placement can be recorded as **observed**. Price, sizes, fabric, embroidery/work type, availability, delivery and return terms require **seller confirmation**.

Generated model imagery is optional marketing media. It must never replace the seller's source media for a design-fidelity decision.

## Create a batch

1. Copy `examples/demo-intake.json` outside Git and replace its seller data and item list. For a Reel, add the original public `https://www.instagram.com/reel/<shortcode>/` URL as `reelUrl` and keep `reelApproval` as `pending` until the seller confirms it shows that exact garment.
2. Provide local source paths and only the observations that are visibly supported.
3. Run:

```bash
npm run intake -- --manifest /path/to/intake.json --batch seller-collection-oct-2026
npm run review -- --batch seller-collection-oct-2026
npm run build -- --batch seller-collection-oct-2026
```

4. Open `dist/seller-collection-oct-2026/index.html` locally and send the seller the review output, not a public catalogue link.
5. Collect missing facts and update `workspace/batches/<batch>/batch.json` only after the seller confirms them.
6. Change item state from `needs-seller-review` to `approved-for-publish` only after all required commercial facts are `seller-confirmed`.

## What the pipeline provides now

- copies local source media into a batch archive;
- creates a transparent source-to-product audit record;
- reports missing seller confirmation;
- builds a mobile-friendly private product-card preview;
- creates product-specific WhatsApp enquiry links when a seller number is supplied.
- embeds a seller-confirmed, public Instagram Reel on the matching product card, with an Instagram fallback link.

## What it intentionally does not do yet

- log into Instagram/WhatsApp;
- scrape third-party content;
- publish listings automatically;
- call paid image-generation APIs;
- infer fabric, pricing, sizes, or inventory from an image.
