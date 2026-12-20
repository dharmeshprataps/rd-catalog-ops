# Which originals still need a dress?

Shopify’s official Files guide documents separate filters for file type and where a file is referenced. It also explains that a change to the file can affect multiple places in the store. The approved local Firecrawl service retrieved the guide with HTTP 200 on 20 December 2026. The instructions establish a merchant interface precedent; they do not measure demand among Instagram sellers. [Shopify Files filters](https://help.shopify.com/en/manual/shopify-admin/productivity-tools/file-uploads)

For issue #18, answer the narrower question a seller faces after a batch upload: “Which of these photos have I already added to a current dress?” Count distinct saved, non-archived products in this shop whose galleries contain each original. A photo used in two dresses should let the seller identify both. A hero image can legitimately appear under “No current product” even while it is visible on the website. A pending video can already belong to a dress. Keep product membership, file readiness and public visibility separate in the wording. Do not present an absence of gallery membership as permission to delete a file.

Check with a shared blouse photo, a branding-only photo and a pending video. Cancel a new dress, then save it, archive it and restore it. Membership should follow the saved product records through each action. Whether this helps sellers avoid duplicate drafts remains an untested hypothesis.

## Next bottleneck: reaching Instagram posts after the first hundred

In `v2/server/jobs.mjs`, `listSources` selects the earliest 100 sources for the entire shop, then derives the displayed summary from those rows. In `v2/web/workspace.mjs`, Imports draws the returned cards with no page navigation. Meanwhile `v2/server/onboarding.mjs` counts all saved sources. With four imports of 30 distinct posts, a shop can therefore report 120 saved posts in setup while showing only 100 in Imports. The later 20 cannot be selected there to open a dress or correct a link. The per-import input cap does not resolve this cumulative mismatch.

A distinct follow-up would add stable pagination to the seller’s saved-post list and show what the counts cover. Retain the existing post-to-product correction actions on every page. Verify with 105 or more synthetic sources, including tied timestamps, an edit on a later page, and a second shop. Confirm browsing issues no new Instagram jobs. Files in a gallery and posts in an import are separate records; the new media-usage filter alone cannot recover an unreachable post.
