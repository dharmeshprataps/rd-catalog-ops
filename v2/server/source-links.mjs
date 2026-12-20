/** Source relationships are seller-owned metadata, resolved only within their shop. */
import {all,validId,first,fail} from './core.mjs';
import {assetView} from './media.mjs';

export function sourceMetadata(source){try{const value=JSON.parse(source.metadata_json);return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch{return{};}}
export async function readSourceRow(env,shopId,sourceId){const source=await first(env,'SELECT * FROM v2_sources WHERE id=? AND shop_id=?',sourceId,shopId);if(!source)fail(404,'Source not found.','source_not_found');return source;}
export const SOURCE_MEDIA_PROVENANCE="'seller_upload','instagram_original','video_frame'";
export function sellerSelectedPhotoIds(source){const ids=sourceMetadata(source).sellerSelectedPhotoIds;return new Set(Array.isArray(ids)?ids.slice(0,1000).filter(validId):[]);}
// A seller-selected edge is not capture evidence. Keep prior legitimate byte
// attestations/captures usable when the content-addressed asset was deduplicated.
// SQL aliases s (source) and a (asset) are deliberately shared by both callers.
export const SOURCE_CAPTURE_EVIDENCE=`(
 NOT EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(s.metadata_json) THEN json_extract(s.metadata_json,'$.sellerSelectedPhotoIds') ELSE '[]' END) selected WHERE selected.value=a.id)
 OR (a.source_post_id=s.id AND a.provenance IN ('instagram_original','video_frame'))
 OR EXISTS(SELECT 1 FROM v2_job_stages att JOIN v2_jobs job ON job.id=att.job_id AND job.shop_id=s.shop_id AND job.kind='instagram_import'
  WHERE att.source_id=s.id AND att.stage='asset_attestation' AND att.status='complete' AND json_valid(att.output_json)
   AND json_extract(att.output_json,'$.assetId')=a.id AND json_extract(att.output_json,'$.sha256')=a.sha256
   AND json_extract(att.output_json,'$.provenance') IN ('instagram_original','video_frame'))
 OR EXISTS(SELECT 1 FROM v2_captures prior JOIN v2_jobs job ON job.id=prior.job_id AND job.shop_id=s.shop_id AND job.kind='instagram_import',
  json_each(CASE WHEN json_valid(prior.metadata_json) THEN json_extract(prior.metadata_json,'$.assetIds') ELSE '[]' END) captured
  WHERE prior.source_id=s.id AND captured.value=a.id)
)`;
export const sourceProductLinksExplicit=source=>sourceMetadata(source).productLinksExplicit===true;
export function sourceProductIds(source){const metadata=sourceMetadata(source),ids=metadata.productIds;return[...new Set([...(Array.isArray(ids)?ids.slice(0,500):[]),...(metadata.productLinksExplicit===true?[]:[source.id])].filter(validId))];}
export async function linkedSourceProducts(env,shopId,source){
 const ids=sourceProductIds(source),rows=await all(env,'SELECT id,title,status FROM v2_products WHERE shop_id=? AND id IN(SELECT value FROM json_each(?))',shopId,JSON.stringify(ids)),map=new Map(rows.map(row=>[row.id,row]));return ids.map(id=>map.get(id)).filter(Boolean);
}
export async function readSourceAssetRows(env,shopId,sourceId){return all(env,`SELECT a.*,s.position FROM v2_source_assets s JOIN v2_sources p ON p.id=s.source_id JOIN v2_assets a ON a.id=s.asset_id AND a.shop_id=p.shop_id WHERE s.source_id=? AND p.shop_id=? AND a.validation_status='ready' AND a.kind IN ('photo','video') AND a.provenance IN (${SOURCE_MEDIA_PROVENANCE}) ORDER BY s.position,a.id`,sourceId,shopId);}
export async function readSourceAssets(env,shopId,sourceId){return(await readSourceAssetRows(env,shopId,sourceId)).map(assetView);}
