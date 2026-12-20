/** Private current gallery usage, resolved in one bounded membership-scoped read. */
import {all,fail} from './core.mjs';
import {assetView} from './media.mjs';

const compare=(a,b)=>a<b?-1:a>b?1:0;
const productOrder=(a,b)=>compare(a.title.toLowerCase(),b.title.toLowerCase())||compare(a.title,b.title)||compare(a.id,b.id);

export async function readAssetsWithUsage(env,shopId,accountId){
 // Keep product names once in the database result, rather than repeating them
 // for every photo. Sentinel rows detect unsupported data without truncation.
 const records=await all(env,`WITH
  member AS MATERIALIZED (
   SELECT s.id FROM v2_shops s JOIN v2_memberships m ON m.shop_id=s.id
    WHERE s.id=? AND m.account_id=?
  ),
  shop_assets AS MATERIALIZED (
   SELECT a.id,a.kind,a.mime_type,a.byte_size,a.width,a.height,a.duration_ms,a.provenance,a.validation_status,a.created_at
    FROM v2_assets a JOIN member s ON s.id=a.shop_id LIMIT 1001
  ),
  shop_products AS MATERIALIZED (
   SELECT p.id,p.title,p.status FROM v2_products p JOIN member s ON s.id=p.shop_id LIMIT 501
  ),
  usage_links AS MATERIALIZED (
   SELECT m.asset_id,m.product_id FROM v2_product_media m
    JOIN shop_products p ON p.id=m.product_id AND p.status IN ('draft','active')
    JOIN shop_assets a ON a.id=m.asset_id AND a.validation_status IN ('ready','pending','rejected')
    LIMIT 18001
  )
  SELECT 'counts' AS record_kind,json_object('assets',(SELECT COUNT(*) FROM shop_assets),
   'products',(SELECT COUNT(*) FROM shop_products),'links',(SELECT COUNT(*) FROM usage_links)) AS data_json FROM member
  UNION ALL
  SELECT 'asset',json_object('id',id,'kind',kind,'mime_type',mime_type,'byte_size',byte_size,
   'width',width,'height',height,'duration_ms',duration_ms,'provenance',provenance,
   'validation_status',validation_status,'created_at',created_at) FROM shop_assets
   WHERE validation_status IN ('ready','pending','rejected')
  UNION ALL
  SELECT 'product',json_object('id',id,'title',title,'status',status) FROM shop_products WHERE status IN ('draft','active')
  UNION ALL
  SELECT 'link',json_object('assetId',asset_id,'productId',product_id) FROM usage_links`,shopId,accountId);
 const counts=records.find(record=>record.record_kind==='counts');
 if(!counts)fail(404,'This shop is not available to your account.','shop_not_found');
 const totals=JSON.parse(counts.data_json);
 if(totals.assets>1000)fail(429,'This shop has reached its media storage allowance.','media_limit');
 if(totals.products>500)fail(429,'This shop has reached its 500-product allowance.','product_limit');
 if(totals.links>18000)fail(429,'This shop exceeds the supported product gallery allowance. Review its saved galleries.','media_usage_limit');
 const assets=[],products=new Map(),usage=new Map();
 for(const record of records){
  if(record.record_kind==='counts')continue;
  const value=JSON.parse(record.data_json);
  if(record.record_kind==='asset')assets.push(value);
  else if(record.record_kind==='product')products.set(value.id,value);
  else if(record.record_kind==='link'){
   if(!usage.has(value.assetId))usage.set(value.assetId,new Set());
   usage.get(value.assetId).add(value.productId);
  }
 }
 return assets.sort((a,b)=>compare(b.created_at,a.created_at)||compare(a.id,b.id)).map(asset=>({
  ...assetView(asset),productUsage:[...(usage.get(asset.id)||[])].map(id=>products.get(id)).filter(Boolean).sort(productOrder),
 }));
}
