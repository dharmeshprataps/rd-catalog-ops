/** Opt-in keyset pages of saved posts. Cursors grant no shop authority. */
import {Buffer} from 'node:buffer';
import {all,fail,validId} from './core.mjs';
import {requireMembership} from './auth.mjs';
import {assetView} from './media.mjs';
import {sourceProductIds,sourceMetadata,sellerSelectedPhotoIds,SOURCE_MEDIA_PROVENANCE} from './source-links.mjs';

const invalidCursor=()=>fail(400,'This saved-post cursor is invalid. Return to the first page.','invalid_source_cursor');
function decodeCursor(value,shopId,unlinked){
 if(typeof value!=='string'||value.length>512||!/^[A-Za-z0-9_-]+$/.test(value))invalidCursor();
 let data;
 try{
  const bytes=Buffer.from(value,'base64url');
  if(bytes.toString('base64url')!==value)invalidCursor();
  data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 }catch{invalidCursor();}
 if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).length!==4||Object.keys(data).some(key=>!['v','shopId','createdAt','id'].includes(key))
  ||data.v!==(unlinked?2:1)||data.shopId!==shopId||!validId(data.id)||typeof data.createdAt!=='string'||!data.createdAt.length||data.createdAt.length>100||/[\u0000-\u001f\u007f]/.test(data.createdAt))invalidCursor();
 return data;
}
const encodeCursor=(row,shopId,unlinked)=>Buffer.from(JSON.stringify({v:unlinked?2:1,shopId,createdAt:row.created_at,id:row.id})).toString('base64url');
export function sourcePageOptions(parameters,shopId){
 const limits=parameters.getAll('limit'),cursors=parameters.getAll('cursor'),links=parameters.getAll('link');
 if(links.length>1 || links.length && !['all','unlinked'].includes(links[0]))fail(400,'Choose a valid saved-post filter.','invalid_source_filter');
 const unlinked=links[0]==='unlinked';
 if(!limits.length&&!cursors.length&&!links.length)return null;
 if(limits.length>1||cursors.length>1)fail(400,'Choose one saved-post page size and cursor.','invalid_source_pagination');
 const raw=limits[0]??'25';
 if(!/^[1-9]\d{0,2}$/.test(raw)||Number(raw)>100)fail(400,'Choose a saved-post page size from 1 to 100.','invalid_source_pagination');
 return{limit:Number(raw),unlinked,after:cursors.length?decodeCursor(cursors[0],shopId,unlinked):null};
}
const compare=(a,b)=>a<b?-1:a>b?1:0;
// Match sourceProductIds: only the first 500 array entries count, the literal
// JSON boolean true disables the implicit ID, and only same-shop UUIDs resolve.
// Short patterns also work within the hosted D1 GLOB complexity limit.
const validUuidSql=column=>`(${column} GLOB '????????-????-[1-8]???-[89abAB]???-????????????'
 AND length(replace(${column},'-',''))=32 AND replace(${column},'-','') NOT GLOB '*[^0-9a-fA-F]*')`;
const metadata="CASE WHEN json_valid(s.metadata_json) THEN s.metadata_json ELSE '{}' END";
const unlinkedIds=`matching AS MATERIALIZED (
 SELECT s.id FROM v2_sources s WHERE s.shop_id=(SELECT id FROM member)
 AND NOT EXISTS (SELECT 1 FROM v2_products p WHERE p.id=s.id AND p.shop_id=s.shop_id
   AND ${validUuidSql('p.id')} AND json_type(${metadata},'$.productLinksExplicit') IS NOT 'true')
 AND NOT EXISTS (SELECT 1 FROM json_each(${metadata},'$.productIds') ref
   WHERE json_type(${metadata},'$.productIds')='array' AND ref.key<500
     AND ref.type='text' AND ${validUuidSql('ref.value')}
     AND (SELECT p.shop_id FROM v2_products p WHERE p.id=ref.value)=s.shop_id)
),`;
export async function listSourcePage(env,shopId,accountId,{limit,after,unlinked=false}){
 const values=[shopId,accountId];
 if(after)values.push(after.id,after.createdAt,after.createdAt,after.id);
 values.push(limit+1);
 const records=await all(env,`WITH
  member AS MATERIALIZED (
   SELECT s.id FROM v2_shops s JOIN v2_memberships m ON m.shop_id=s.id WHERE s.id=? AND m.account_id=?
  ),
  ${after?`anchor AS MATERIALIZED (
   SELECT s.id FROM v2_sources s JOIN member m ON m.id=s.shop_id WHERE s.id=? AND s.created_at=?
  ),`:''}
  ${unlinked?unlinkedIds:''}
  page AS MATERIALIZED (
   SELECT s.* FROM v2_sources s JOIN member m ON m.id=s.shop_id
    ${unlinked?'JOIN matching ON matching.id=s.id':''}
    ${after?'WHERE EXISTS(SELECT 1 FROM anchor) AND (s.created_at,s.id)>(?,?)':''}
    ORDER BY s.created_at,s.id LIMIT ?
  )
  SELECT 'meta' AS record_kind,json_object('totalCaptured',(SELECT COUNT(*) FROM v2_sources WHERE shop_id=(SELECT id FROM member)),
   ${unlinked?"'totalMatching',(SELECT COUNT(*) FROM matching),":''}
   'anchorValid',${after?'EXISTS(SELECT 1 FROM anchor)':'1'}) AS data_json FROM member
  UNION ALL
  SELECT 'source',json_object('id',id,'canonical_url',canonical_url,'caption',caption,'status',status,
   'metadata_json',metadata_json,'version',version,'created_at',created_at) FROM page`,...values);
 const meta=records.find(record=>record.record_kind==='meta');
 if(!meta)fail(404,'This shop is not available to your account.','shop_not_found');
 const totals=JSON.parse(meta.data_json);
 if(!totals.anchorValid)fail(409,'The saved post at this page boundary changed or was removed. Return to the first page.','source_cursor_stale');
 const candidates=records.filter(record=>record.record_kind==='source').map(record=>JSON.parse(record.data_json)).sort((a,b)=>compare(a.created_at,b.created_at)||compare(a.id,b.id));
 const hasMore=candidates.length>limit,rows=candidates.slice(0,limit),sources=await hydrateSourceRows(env,shopId,rows,{unlinked});
 await requireMembership(env,accountId,shopId);
 return{sources,summary:{...sourceSummary(sources),scope:'page',totalCaptured:totals.totalCaptured,...unlinked?{totalMatching:totals.totalMatching}:{}},
  pageInfo:{nextCursor:hasMore?encodeCursor(rows.at(-1),shopId,unlinked):null,hasMore}};
}
export async function hydrateSourceRows(env,shopId,rows,{unlinked=false}={}){
 const pageIds=JSON.stringify(rows.map(row=>row.id)),productIds=unlinked?[]:[...new Set(rows.flatMap(sourceProductIds))];
 const [assets,products]=await Promise.all([
  rows.length?all(env,`SELECT a.*,s.source_id,s.position FROM v2_source_assets s JOIN v2_sources p ON p.id=s.source_id JOIN v2_assets a ON a.id=s.asset_id AND a.shop_id=p.shop_id WHERE p.shop_id=? AND s.source_id IN(SELECT value FROM json_each(?)) AND a.validation_status='ready' AND a.kind IN ('photo','video') AND a.provenance IN (${SOURCE_MEDIA_PROVENANCE}) ORDER BY s.position,a.id`,shopId,pageIds):[],
  productIds.length?all(env,'SELECT id,title,status FROM v2_products WHERE shop_id=? AND id IN(SELECT value FROM json_each(?))',shopId,JSON.stringify(productIds)):[],
 ]);
 const owned=new Map(products.map(product=>[product.id,product])),mediaBySource=new Map();
 for(const asset of assets){if(!mediaBySource.has(asset.source_id))mediaBySource.set(asset.source_id,[]);mediaBySource.get(asset.source_id).push(assetView(asset));}
 return rows.map(row=>{
  const selected=sellerSelectedPhotoIds(row),media=(mediaBySource.get(row.id)||[]).map(asset=>asset.kind==='photo'&&selected.has(asset.id)?{...asset,sourceSelection:'seller_selected'}:asset),linked=sourceProductIds(row).map(id=>owned.get(id)).filter(Boolean),receipt=sourceMetadata(row).sellerPhotoAssignment;
  const supplied=receipt&&selected.has(receipt.assetId)&&media.some(asset=>asset.kind==='photo'&&asset.id===receipt.assetId)&&typeof receipt.selectedAt==='string'
   ?{assetId:receipt.assetId,provenance:'seller_selected',selectedAt:receipt.selectedAt}:null;
  return{id:row.id,version:row.version,url:row.canonical_url,caption:row.caption,status:row.status,
   mediaOrder:media.map(asset=>asset.id),photos:media.filter(asset=>asset.kind==='photo'),videos:media.filter(asset=>asset.kind==='video'),productIds:linked.map(product=>product.id),products:linked,...supplied?{suppliedPhoto:supplied}:{}};
 });
}
export const sourceSummary=sources=>({captured:sources.length,usable:sources.filter(source=>source.photos.length).length,
 photos:sources.reduce((count,source)=>count+source.photos.length,0),videos:sources.reduce((count,source)=>count+source.videos.length,0)});
