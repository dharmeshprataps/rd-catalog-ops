/** Compare product membership without transferring galleries, private facts or whole snapshots. */
import {fail,first,validId} from './core.mjs';
import {hasPublishableProductDetails} from './readiness.mjs';

export async function publicationChanges(env,shop,accountId) {
 const row=await first(env,`SELECT s.draft_version,s.published_revision_id,p.revision,
   CASE WHEN json_valid(p.snapshot_json) THEN json_type(p.snapshot_json,'$.products') END AS products_type,
   (SELECT json_group_array(json_object('id',id,'title',title,'readyCover',ready_cover))
    FROM (SELECT d.id,d.title,EXISTS(
      SELECT 1 FROM v2_product_media pm JOIN v2_assets a ON a.id=pm.asset_id
      WHERE pm.product_id=d.id AND pm.asset_id=d.cover_asset_id AND a.shop_id=d.shop_id
        AND a.kind='photo' AND a.validation_status='ready'
    ) AS ready_cover FROM v2_products d WHERE d.shop_id=s.id AND d.status='active'
    ORDER BY d.sort_order,d.created_at,d.id LIMIT 501)) AS candidates,
   (SELECT json_group_array(json_object('id',id,'title',title))
    FROM (SELECT CASE WHEN j.type='object' THEN json_extract(j.value,'$.id') END AS id,
                 CASE WHEN j.type='object' THEN json_extract(j.value,'$.title') END AS title
          FROM json_each(CASE WHEN json_valid(p.snapshot_json) THEN p.snapshot_json END,'$.products') j
          ORDER BY CAST(j.key AS INTEGER) LIMIT 501)) AS published
   FROM v2_shops s JOIN v2_memberships m ON m.shop_id=s.id AND m.account_id=?
   LEFT JOIN v2_publications p ON p.id=s.published_revision_id AND p.shop_id=s.id
   WHERE s.id=?`,accountId,shop.id);
 if(!row)fail(404,'This shop is not available to your account.','shop_not_found');
 if(row.draft_version!==shop.draft_version || row.published_revision_id!==shop.published_revision_id)
  fail(409,'The shop changed while comparing dresses. Refresh the comparison.','version_conflict');
 const candidates=JSON.parse(row.candidates),published=JSON.parse(row.published);
 if(candidates.length>500)fail(429,'This shop exceeds the supported product limit.','product_limit');
 const previousIds=new Set(published.map(p=>p.id));
 if(row.published_revision_id && (!row.revision || row.products_type!=='array' || published.length>500 ||
    previousIds.size!==published.length || published.some(p=>!validId(p.id)||typeof p.title!=='string')))
  fail(503,'The current publication could not be compared. Reload and try again.','invalid_publication');
 const eligible=candidates.filter(p=>hasPublishableProductDetails(p.title,p.readyCover));
 const eligibleIds=new Set(eligible.map(p=>p.id));
 const added=eligible.filter(p=>!previousIds.has(p.id)).map(({id,title})=>({id,title}));
 const removed=published.filter(p=>!eligibleIds.has(p.id));
 return {draftVersion:row.draft_version,publishedRevision:row.revision,candidateCount:eligible.length,
   blockedProductCount:candidates.length-eligible.length,addedCount:added.length,removedCount:removed.length,added,removed};
}
