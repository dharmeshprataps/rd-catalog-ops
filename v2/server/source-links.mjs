/** Source relationships are seller-owned metadata, resolved only within their shop. */
import {all,validId} from './core.mjs';
import {assetView} from './media.mjs';

export function sourceMetadata(source){try{const value=JSON.parse(source.metadata_json);return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch{return{};}}
export const sourceProductLinksExplicit=source=>sourceMetadata(source).productLinksExplicit===true;
export function sourceProductIds(source){const metadata=sourceMetadata(source),ids=metadata.productIds;return[...new Set([...(Array.isArray(ids)?ids.slice(0,500):[]),...(metadata.productLinksExplicit===true?[]:[source.id])].filter(validId))];}
export async function linkedSourceProducts(env,shopId,source){
 const ids=sourceProductIds(source),rows=await all(env,'SELECT id,title,status FROM v2_products WHERE shop_id=? AND id IN(SELECT value FROM json_each(?))',shopId,JSON.stringify(ids)),map=new Map(rows.map(row=>[row.id,row]));return ids.map(id=>map.get(id)).filter(Boolean);
}
export async function readSourceAssets(env,shopId,sourceId){return(await all(env,"SELECT a.* FROM v2_source_assets s JOIN v2_sources p ON p.id=s.source_id JOIN v2_assets a ON a.id=s.asset_id AND a.shop_id=p.shop_id WHERE s.source_id=? AND p.shop_id=? AND a.validation_status='ready' ORDER BY s.position,a.id",sourceId,shopId)).map(assetView);}
