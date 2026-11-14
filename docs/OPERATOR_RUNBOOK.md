# Operator runbook

## Build a profile catalogue

Run `npm run dev` and open http://127.0.0.1:4173.

1. Enter the profile URL, keep the limit at 100 (or choose fewer for a first pass), and select **Build catalogue**.
2. Watch the import and AI analysis job states. The importer checkpoints captured posts, and a new run resumes that day's batch.
3. Inspect product groups, grouping evidence and excluded-source reasons. The image analysis describes visible design; it cannot establish fabric composition, work technique, price or stock.
4. Switch to the catalogue to view products, their source photos and matching original Reels.
5. Record seller-confirmed facts in product review before using the collection commercially.

Use **import only** for a source archive and **analyze collection** to run account-backed vision on an existing batch. A failed stage reports its actual error; it is never presented as a completed catalogue.

Profile collection follows display order including pinned posts. The number of posts collected and the number of distinct garments are different quantities. Fewer than 100 accessible posts is a valid partial intake and must remain visible in job metadata.

## ChatGPT account

`codex login status` should report **Logged in using ChatGPT**. Sign in using `codex login` when needed. The worker uses explicit image attachments and structured output, caches per-post observations, then checks candidate product merges visually. It does not use a ChatGPT browser session or read/export auth tokens.

Rate limits and auth failures leave the source archive available. Restore access and retry the analysis stage.

## Playable Reels

Each product retains original Instagram permalinks. The importer saves a video only when the ordinary browser session exposes a supported media URL; it never bypasses access controls. Local videos have a Play/Pause button, native controls and byte-range seeking. Without a verified video, the catalogue explicitly says local playback is unavailable and links to Instagram; the embedded player is optional. Explicitly resume the import to retry failed video checks while retaining existing source photos and completed product analysis.

A Reel attached by the AI is a proposed garment match until reviewed. Multiple Reels can belong to one product; editing the first original URL does not discard the others.

## Shopper photo try-on

The buyer selects a garment, uploads a full-length photo and explicitly requests a try-on after accepting photo processing. Uploading or browsing alone never generates an image.

Use the visible Choose File control, drop a supported image into the upload box, or paste a copied image while the try-on panel is open. Invalid or corrupt images produce a local error instead of enabling generation. Some embedded browser previews may not open a system file dialog; use drop/paste or open the catalogue in a regular browser in that case.

The server starts a local Codex worker using the existing ChatGPT sign-in and built-in image generation. It supplies the person photo as the identity reference, the garment photo as the outfit reference, and the detailed garment observations in the prompt. Unsuitable multi-outfit sources are blocked by product eligibility. Each request asks for one image and consumes included account usage. The worker never switches to another provider or a paid API.

No API key is required. `codex login status` must report ChatGPT sign-in and `codex features list` must include the enabled native `image_generation` capability. Check [official image generation guidance](https://learn.chatgpt.com/docs/image-generation) for CLI support.

A request ID and durable job record prevent accidental re-submission. An interrupted or uncertain run can have consumed usage, so it is never automatically repeated. Polling reads the existing job. Completion requires a successful image-generation tool event and a validated image artifact, rather than trusting the worker's final prose.

Input photos are removed after successful result retrieval. Jobs/results expire after 24 hours, with cleanup at startup and every minute while running. Delete in the try-on viewer to remove local media immediately. Local deletion does not control OpenAI's retention or undo already consumed usage.

## Local files

- `workspace/batches/<batch>/batch.json`: sources, grouped products, observations, exclusions and seller facts.
- `workspace/batches/<batch>/media/`: original photos and optional Reel videos.
- `workspace/pipeline/`: durable jobs and structured analysis checkpoints.
- `workspace/tryon/<id>/`: private generation job and temporary media.
- `dist/`: legacy static previews.
- `.env.local`: private service configuration.

All these paths are ignored by Git. Preserve original source images for checking neckline, sleeves, borders and embroidery. A generated shopper preview never replaces that reference.

## Local API

| Route | Purpose |
| --- | --- |
| GET /api/pipeline | Service readiness and recent jobs |
| POST /api/pipeline/run | Import and analyze a profile |
| POST /api/pipeline/import | Import sources only |
| POST /api/pipeline/analyze | Analyze an existing batch |
| GET /api/jobs/:id | Read stage progress/results |
| GET /api/batches | List collections |
| GET /api/batches/:id | Read products and source evidence |
| PATCH /api/batches/:id/items/:slug | Update seller facts and review |
| GET /api/tryon/config | ChatGPT login and native image-generation readiness |
| POST /api/tryon | Generate one account-backed preview with photo and consent |
| GET /api/tryon/:id | Read the existing local generation job |
| DELETE /api/tryon/:id | Remove local input/result media |

The app binds to 127.0.0.1, checks browser origin and caps upload sizes. These operator routes and the ChatGPT login are not a public multi-tenant backend. Add seller authentication and shopper quotas/billing before public deployment.

## Legacy CLI

    npm run intake -- --manifest /path/to/intake.json --batch seller-collection
    npm run review -- --batch seller-collection
    npm run build -- --batch seller-collection
    npm run import:instagram -- --profile https://www.instagram.com/SELLER/ --limit 100

The static builder produces a private review draft, not the live try-on experience.
