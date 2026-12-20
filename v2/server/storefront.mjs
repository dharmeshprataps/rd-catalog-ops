/** A publication is an immutable, audience-safe rendering contract. */
import {all,first,fail,json,uuid,sha256,nowIso} from './core.mjs';
import {assetView} from './media.mjs';
import {themeView,positiveVersion,objectKeys} from './theme.mjs';
import {assessPublicationReadiness} from './readiness.mjs';
import {measurementsView} from './measurements.mjs';
import {isShopAddress} from '../shared/shop-address.mjs';
import {galleryMediaView} from './photo-descriptions.mjs';

export const shopView=row=>({id:row.id,slug:row.slug,name:row.name,instagramHandle:row.instagram_handle,whatsappNumber:row.whatsapp_number,description:row.description,logoAssetId:row.logo_asset_id,heroAssetId:row.hero_asset_id,draftVersion:row.draft_version,publishedRevisionId:row.published_revision_id,createdAt:row.created_at,updatedAt:row.updated_at});
const parseArray=value=>{try{const result=JSON.parse(value);return Array.isArray(result)?result:[];}catch{return[];}};
export function productView(row,assets=[],{published=false}={}){
 const media=assets.filter(asset=>asset.product_id===row.id&&(!published||asset.validation_status==='ready')).map(asset=>galleryMediaView({...assetView(asset),position:asset.position,altText:asset.alt_text}));
 return{id:row.id,title:row.title,description:row.description,priceMinor:row.price_on_request?null:row.price_minor,currency:row.currency,priceOnRequest:Boolean(row.price_on_request),sizes:parseArray(row.sizes_json),colour:row.colour,fabric:row.fabric,work:row.work,availability:row.availability,status:row.status,sortOrder:row.sort_order,version:row.version,coverAssetId:row.cover_asset_id,reelUrls:parseArray(row.reel_urls_json),measurements:measurementsView(row.measurements_json),media,createdAt:row.created_at,updatedAt:row.updated_at};
}
export async function readProducts(env,shopId,{published=false}={}){
 const [rows,assets]=await Promise.all([all(env,`SELECT p.*,m.data_json AS measurements_json FROM v2_products p LEFT JOIN v2_product_measurements m ON m.product_id=p.id WHERE p.shop_id=?${published?" AND p.status='active'":''} ORDER BY p.sort_order,p.created_at,p.id LIMIT 501`,shopId),all(env,'SELECT a.*,m.product_id,m.position,m.alt_text FROM v2_product_media m JOIN v2_products p ON p.id=m.product_id JOIN v2_assets a ON a.id=m.asset_id AND a.shop_id=p.shop_id WHERE p.shop_id=? ORDER BY m.position,a.id',shopId)]);
 if(rows.length>500)fail(429,'This shop has reached its 500-product allowance.','product_limit');return rows.map(row=>productView(row,assets,{published}));
}
export async function readCollections(env,shopId,{allowedProductIds=null}={}){
 const [rows,links]=await Promise.all([all(env,'SELECT * FROM v2_collections WHERE shop_id=? ORDER BY sort_order,created_at,id LIMIT 101',shopId),all(env,'SELECT cp.* FROM v2_collection_products cp JOIN v2_collections c ON c.id=cp.collection_id JOIN v2_products p ON p.id=cp.product_id AND p.shop_id=c.shop_id WHERE c.shop_id=? ORDER BY cp.position,cp.product_id',shopId)]);
 if(rows.length>100)fail(429,'This shop has reached its collection allowance.','collection_limit');
 return rows.map(row=>({id:row.id,name:row.name,slug:row.slug,coverAssetId:row.cover_asset_id,sortOrder:row.sort_order,version:row.version,productIds:links.filter(link=>link.collection_id===row.id&&(!allowedProductIds||allowedProductIds.has(link.product_id))).map(link=>link.product_id),createdAt:row.created_at,updatedAt:row.updated_at}));
}
export async function draftSnapshot(env,shop,{requirePublishable=false}={}){
 const [products,theme,files]=await Promise.all([readProducts(env,shop.id,{published:true}),first(env,'SELECT * FROM v2_themes WHERE shop_id=?',shop.id),all(env,"SELECT * FROM v2_assets WHERE shop_id=? AND validation_status='ready'",shop.id)]);
 const assets=new Map(files.map(row=>[row.id,row])),config=themeView(theme).config,ids=new Set(products.map(product=>product.id));
 const collections=await readCollections(env,shop.id,{allowedProductIds:ids});
 const publicShop={id:shop.id,slug:shop.slug,name:shop.name,instagramHandle:shop.instagram_handle,whatsappNumber:shop.whatsapp_number,description:shop.description,logoAssetId:shop.logo_asset_id,heroAssetId:shop.hero_asset_id,logo:assetView(assets.get(shop.logo_asset_id)),hero:assetView(assets.get(shop.hero_asset_id)),url:`/v2/s/${shop.slug}`};
 if(requirePublishable){const blocker=assessPublicationReadiness({shop:publicShop,products}).blockers[0];if(blocker)fail(400,blocker.message,blocker.code);}
 // A missing/archived featured product is omitted without exposing its private fields.
 config.featuredProductIds=config.featuredProductIds.filter(id=>ids.has(id));
 const result={schemaVersion:1,shop:publicShop,theme:config,products,collections:collections.filter(collection=>collection.productIds.length),revision:null,publishedAt:null};
 for(const collection of result.collections){collection.cover=assetView(assets.get(collection.coverAssetId));if(collection.cover?.kind!=='photo'){collection.cover=null;collection.coverAssetId=null;}}
 const current=await first(env,'SELECT draft_version FROM v2_shops WHERE id=?',shop.id);if(current?.draft_version!==shop.draft_version)fail(409,'Your shop changed while the preview was loading. Please refresh.','version_conflict');
 return result;
}
export function snapshotAssetIds(snapshot){
 return [...new Set([snapshot.shop.logo?.id,snapshot.shop.hero?.id,...snapshot.products.flatMap(product=>product.media.map(asset=>asset.id)),...snapshot.collections.map(collection=>collection.cover?.id)].filter(Boolean))];
}
export async function publishSnapshot(env,user,shop,data,{restore=false}={}){
 objectKeys(data,restore?['publicationId','expectedVersion']:['expectedVersion']);positiveVersion(data.expectedVersion);if(data.expectedVersion!==shop.draft_version)fail(409,'Your shop changed. Refresh before publishing.','version_conflict');
 let snapshot,restoredFrom;
 if(restore){
  const previous=await first(env,'SELECT * FROM v2_publications WHERE id=? AND shop_id=?',data.publicationId,shop.id);if(!previous)fail(404,'Published version not found.','publication_not_found');
  try{snapshot=JSON.parse(previous.snapshot_json);}catch{fail(503,'That published version could not be restored.','invalid_publication');}restoredFrom=previous.id;
 }else {
  snapshot=await draftSnapshot(env,shop,{requirePublishable:true});
  const aliases=await all(env,`SELECT json_extract(payload_json,'$.sampleId') AS sample_id,
    MIN(json_extract(payload_json,'$.productId')) AS product_id FROM v2_events
    WHERE shop_id=? AND type='retained_sample_garment' GROUP BY sample_id
    HAVING COUNT(DISTINCT json_extract(payload_json,'$.productId'))=1
      AND product_id IN (SELECT value FROM json_each(?))`,
    shop.id,JSON.stringify(snapshot.products.map(product=>product.id)));
  if(aliases.length) snapshot.legacyProductIds=Object.fromEntries(aliases.map(row=>[row.sample_id,row.product_id]));
 }
 for(const product of snapshot.products){product.measurements=measurementsView(product.measurements);product.media=product.media.map(galleryMediaView);}
 const assetIds=snapshotAssetIds(snapshot);
 if(assetIds.length){const ready=await first(env,"SELECT COUNT(*) AS count FROM v2_assets WHERE shop_id=? AND validation_status='ready' AND id IN(SELECT value FROM json_each(?))",shop.id,JSON.stringify(assetIds));if(ready.count!==assetIds.length)fail(409,'Some selected media became unavailable. Refresh before publishing.','media_changed');}
 const latest=await first(env,'SELECT MAX(revision) AS revision FROM v2_publications WHERE shop_id=?',shop.id),revision=(latest?.revision||0)+1,id=uuid(),stamp=nowIso(),token=uuid();
 snapshot={...snapshot,revision,publishedAt:stamp};const encoded=JSON.stringify(snapshot);if(new TextEncoder().encode(encoded).length>2*1024*1024)fail(413,'This catalogue is too large to publish as one website.','publication_too_large');const digest=await sha256(encoded);
 const fence="EXISTS(SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?)";
 const mediaFence="(SELECT COUNT(*) FROM v2_assets WHERE shop_id=? AND validation_status='ready' AND id IN(SELECT value FROM json_each(?)))=?";
 const result=await env.DB.batch([
  env.DB.prepare(`UPDATE v2_shops SET mutation_token=?,draft_version=draft_version+1,updated_at=? WHERE id=? AND draft_version=? AND EXISTS(SELECT 1 FROM v2_memberships WHERE shop_id=? AND account_id=? AND role IN ('owner','editor')) AND ${mediaFence}`).bind(token,stamp,shop.id,shop.draft_version,shop.id,user.id,shop.id,JSON.stringify(assetIds),assetIds.length),
  env.DB.prepare(`INSERT INTO v2_publications(id,shop_id,revision,snapshot_json,content_hash,published_by,created_at) SELECT ?,?,?,?,?,?,? WHERE ${fence}`).bind(id,shop.id,revision,encoded,digest,user.id,stamp,shop.id,token),
  env.DB.prepare(`INSERT INTO v2_publication_assets(publication_id,asset_id) SELECT ?,value FROM json_each(?) WHERE ${fence}`).bind(id,JSON.stringify(assetIds),shop.id,token),
  env.DB.prepare('UPDATE v2_shops SET published_revision_id=? WHERE id=? AND mutation_token=?').bind(id,shop.id,token),
 ]);
 if(Number(result[0]?.meta?.changes)!==1)fail(409,'Your shop or its media changed. Refresh before publishing.','version_conflict');
 return{publication:{id,revision,publishedAt:stamp,productCount:snapshot.products.length,...(restoredFrom?{restoredFrom}:{})},shop:shopView(await first(env,'SELECT * FROM v2_shops WHERE id=?',shop.id))};
}
// Public content and event eligibility use the same exact current publication.
export async function publishedStorefrontRow(env,slug){
 if(!isShopAddress(slug))return null;
 return first(env,'SELECT s.id AS shop_id,s.slug,p.id AS publication_id,p.snapshot_json,p.content_hash FROM v2_shops s JOIN v2_publications p ON p.id=s.published_revision_id AND p.shop_id=s.id WHERE s.slug=?',slug);
}
export async function handleStorefront(request,env,slug){
 if(!['GET','HEAD'].includes(request.method))fail(405,'Use GET to read the catalogue.','method_not_allowed');
 const row=await publishedStorefrontRow(env,slug);if(!row)fail(404,'This shop has not been published yet.','shop_not_published');
 let snapshot;try{snapshot=JSON.parse(row.snapshot_json);}catch{fail(503,'This catalogue is temporarily unavailable.','invalid_publication');}
 // Readiness withdrawal is immediate even when an older publication references an asset.
 const ids=snapshotAssetIds(snapshot),files=await all(env,"SELECT a.* FROM v2_assets a JOIN v2_publication_assets p ON p.asset_id=a.id WHERE p.publication_id=? AND a.shop_id=? AND a.validation_status='ready' AND a.id IN(SELECT value FROM json_each(?))",row.publication_id,row.shop_id,JSON.stringify(ids)),assets=new Map(files.map(asset=>[asset.id,asset])),ready=new Set(assets.keys());
 for(const product of snapshot.products){product.measurements=measurementsView(product.measurements);product.media=product.media.filter(asset=>ready.has(asset.id)).map(galleryMediaView);if(!product.media.some(asset=>asset.id===product.coverAssetId))product.coverAssetId=null;}
 for(const type of ['logo','hero'])if(snapshot.shop[type]&&!ready.has(snapshot.shop[type].id))snapshot.shop[type]=null;
 // Collection links come only from this publication, including on rollback. Never
 // borrow unpublished product/status edits to decide which live edit can be shared.
 const publishedProducts=new Set(snapshot.products.filter(product=>product.status==='active').map(product=>product.id));
 snapshot.collections=snapshot.collections.map(collection=>{
  const productIds=[...new Set((Array.isArray(collection.productIds)?collection.productIds:[]).filter(id=>publishedProducts.has(id)))];
  const cover=collection.cover?.id===collection.coverAssetId?assets.get(collection.coverAssetId):null;
  return{...collection,productIds,cover:cover?.kind==='photo'?assetView(cover):null,coverAssetId:cover?.kind==='photo'?cover.id:null};
 }).filter(collection=>collection.productIds.length);
 return request.method==='HEAD'?new Response(null,{status:200,headers:{'cache-control':'no-store'}}):json({storefront:snapshot},200,{'etag':`"${row.content_hash}"`});
}
