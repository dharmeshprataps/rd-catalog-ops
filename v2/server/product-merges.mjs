/** A merge changes private catalogue relationships. The archived dress keeps its own complete record. */
import {all,changed,fail,first,json,nowIso,readJson,sha256,strictObject,uuid,validId} from './core.mjs';
import {requireShopEditor,SHOP_EDITOR_EXISTS} from './auth.mjs';
import {readProduct} from './product-reads.mjs';
import {sourceProductIds} from './source-links.mjs';
import {sourceIntentRecorded,sourceIntentReceipt} from './source-attachment-intents.mjs';

const receiptType='product_draft_merge';
const fence='EXISTS (SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?)';
const conflict=()=>fail(409,'The dresses or shop changed. Preview the combination again.','merge_conflict');
const meta="CASE WHEN json_valid(s.metadata_json) THEN s.metadata_json ELSE '{}' END";
const affectedSources=`s.shop_id=? AND (
 (s.id=? AND json_type(${meta},'$.productLinksExplicit') IS NOT 'true')
 OR EXISTS (SELECT 1 FROM json_each(${meta},'$.productIds') ref
 WHERE json_type(${meta},'$.productIds')='array' AND ref.key<500 AND ref.value=? AND ref.type='text'))`;
const publicationHistory=`SELECT 1 FROM v2_publications p WHERE p.shop_id=? AND CASE
 WHEN NOT json_valid(p.snapshot_json) THEN 1
 WHEN json_type(p.snapshot_json,'$.products') IS NOT 'array' THEN 1
 ELSE EXISTS (SELECT 1 FROM json_each(p.snapshot_json,'$.products') prod
 WHERE json_extract(prod.value,'$.id') IN (?,?)) END`;

function redirectIds(ids,keepId,duplicateId){
 // If the keeper already has a chosen position, preserve it.
 if(ids.includes(keepId))return ids.filter(id=>id!==duplicateId);
 return ids.map(id=>id===duplicateId?keepId:id);
}

async function planMerge(env,shop,keepId,duplicateId){
 const sourceArgs=[shop.id,duplicateId,duplicateId];
 const [keep,duplicate,history,sources,collections,theme]=await Promise.all([
  readProduct(env,shop.id,keepId),readProduct(env,shop.id,duplicateId),
  first(env,publicationHistory,shop.id,keepId,duplicateId),
  all(env,`SELECT s.id,s.version,s.canonical_url,s.metadata_json FROM v2_sources s WHERE ${affectedSources} ORDER BY s.id LIMIT 101`,...sourceArgs),
  all(env,`SELECT c.id,c.version FROM v2_collections c JOIN v2_collection_products m ON m.collection_id=c.id
    WHERE c.shop_id=? AND m.product_id=? ORDER BY c.id`,shop.id,duplicateId),
  first(env,'SELECT config_json,version FROM v2_themes WHERE shop_id=?',shop.id)
 ]);
 if(!keep||!duplicate)fail(404,'Choose two dresses in this shop.','product_not_found');
 if(history||keep.status!=='draft'||duplicate.status!=='draft')
  fail(409,'Only two never-published draft dresses can be combined.','merge_ineligible');
 if(sources.length>100)fail(409,'This dress has more than 100 linked posts. Move some post links before combining it.','merge_source_limit');
 const existing=new Set(keep.media.map(asset=>asset.id));
 const distinct=duplicate.media.filter(asset=>!existing.has(asset.id));
 const added=distinct.filter(asset=>asset.validationStatus==='ready'&&['photo','video'].includes(asset.kind)
  &&['seller_upload','instagram_original','video_frame'].includes(asset.provenance));
 const start=keep.media.length?Math.max(...keep.media.map(asset=>asset.position))+1:0;
 const gallery=[...keep.media,...added.map((asset,i)=>({...asset,position:start+i}))];
 if(gallery.length>36||gallery.filter(a=>a.kind==='photo').length>24||gallery.filter(a=>a.kind==='video').length>12)
  fail(409,'The combined gallery exceeds 24 photos or 12 videos. Edit the drafts before combining them.','merge_gallery_limit');
 const reelUrls=[...new Set([...keep.reelUrls,...duplicate.reelUrls])];
 if(reelUrls.length>12)fail(409,'The combined dress exceeds 12 original Instagram links. Edit its links first.','merge_reel_limit');
 const config=theme?JSON.parse(theme.config_json):{};
 const featuredIds=config.featuredProductIds||[];
 const redirects=sources.map(source=>{
  const ids=redirectIds(sourceProductIds(source),keepId,duplicateId);
  if(ids.length>500)fail(409,'A linked post has too many dresses to combine safely.','merge_source_limit');
  return{id:source.id,version:source.version,ids};
 });
 const preview={keepId,duplicateId,keepTitle:keep.title,duplicateTitle:duplicate.title,coverAssetId:keep.coverAssetId,
  gallery,reelUrls,sources:sources.map(row=>({id:row.id,url:row.canonical_url})),collectionCount:collections.length,
  featured:featuredIds.includes(duplicateId),skippedMediaCount:distinct.length-added.length};
 const mediaState=[keep,duplicate].flatMap(product=>product.media.map(asset=>({
  productId:product.id,id:asset.id,status:asset.validationStatus,kind:asset.kind,position:asset.position,provenance:asset.provenance
 })));
 const proof=[shop.id,shop.draft_version,keep.version,duplicate.version,preview,redirects,mediaState,collections,theme?.version];
 preview.previewToken=await sha256(JSON.stringify(proof));
 return{preview,keep,duplicate,redirects,sourceArgs,collections,mediaState,
  featuredIds:redirectIds(featuredIds,keepId,duplicateId),added:gallery.slice(keep.media.length)};
}

export async function handleProductMerge(request,env,user,shopId,previewOnly){
 if(request.method!=='POST')fail(405,'Use POST for a dress combination.','method_not_allowed');
 const shop=await requireShopEditor(env,user.id,shopId);
 const data=strictObject(await readJson(request),previewOnly?['keepId','duplicateId']:['keepId','duplicateId','commandId','previewToken']);
 const {keepId,duplicateId,commandId,previewToken}=data;
 if(!validId(keepId)||!validId(duplicateId)||keepId===duplicateId)fail(400,'Choose two different saved dresses.','invalid_merge');
 let intent;
 const result=replayed=>json({keepId,duplicateId,replayed});
 if(!previewOnly){
  if(!validId(commandId)||typeof previewToken!=='string'||!/^[a-f0-9]{64}$/.test(previewToken))fail(400,'Preview these dresses before confirming.','invalid_merge');
  intent={id:commandId.toLowerCase(),inputHash:await sha256(JSON.stringify([user.id,keepId,duplicateId,previewToken]))};
  if(await sourceIntentRecorded(env,shopId,intent,receiptType,'merge_command_conflict'))return result(true);
 }
 const replay=async()=>{
  await requireShopEditor(env,user.id,shopId);
  return !previewOnly&&await sourceIntentRecorded(env,shopId,intent,receiptType,'merge_command_conflict');
 };
 let plan;
 try{plan=await planMerge(env,shop,keepId,duplicateId);}catch(error){
  if(await replay())return result(true);
  throw error;
 }
 if(previewOnly){
  const current=await requireShopEditor(env,user.id,shopId);
  if(current.draft_version!==shop.draft_version)conflict();
  return json({preview:plan.preview});
 }
 if(plan.preview.previewToken!==previewToken){
  if(await replay())return result(true);
  conflict();
 }
 const stamp=nowIso(),token=uuid(),args=[shopId,token];
 const stmt=(sql,...values)=>env.DB.prepare(sql).bind(...values);
 const inCollections='SELECT value FROM json_each(?)';
 const collectionIds=JSON.stringify(plan.collections.map(row=>row.id));
 const redirectJson=JSON.stringify(plan.redirects);
 // Workers can change validation and source links independently of product versions.
 // Compare their live sets inside the same transaction that claims the shop version.
 const claim=stmt(`UPDATE v2_shops SET draft_version=draft_version+1,mutation_token=?,updated_at=?
 WHERE id=? AND draft_version=? AND ${SHOP_EDITOR_EXISTS}
 AND EXISTS(SELECT 1 FROM v2_products WHERE id=? AND shop_id=? AND status='draft' AND version=?)
 AND EXISTS(SELECT 1 FROM v2_products WHERE id=? AND shop_id=? AND status='draft' AND version=?)
 AND NOT EXISTS(${publicationHistory})
 AND NOT EXISTS(SELECT 1 FROM v2_events WHERE id=?)
 AND (SELECT count(*) FROM v2_sources s WHERE ${affectedSources})=?
 AND NOT EXISTS(SELECT 1 FROM json_each(?) r WHERE NOT EXISTS(SELECT 1 FROM v2_sources s
  WHERE s.id=json_extract(r.value,'$.id') AND s.shop_id=? AND s.version=json_extract(r.value,'$.version') AND ${affectedSources}))
 AND (SELECT count(*) FROM v2_product_media WHERE product_id IN (?,?))=?
 AND NOT EXISTS(SELECT 1 FROM json_each(?) m WHERE NOT EXISTS(SELECT 1 FROM v2_product_media pm JOIN v2_assets a ON a.id=pm.asset_id
  WHERE a.shop_id=? AND pm.product_id=json_extract(m.value,'$.productId') AND a.id=json_extract(m.value,'$.id')
  AND a.kind=json_extract(m.value,'$.kind') AND a.provenance=json_extract(m.value,'$.provenance') AND pm.position=json_extract(m.value,'$.position')
  AND (CASE a.validation_status WHEN 'uploading' THEN 'pending' ELSE a.validation_status END)=json_extract(m.value,'$.status')))`,
 token,stamp,shopId,shop.draft_version,shopId,user.id,keepId,shopId,plan.keep.version,duplicateId,shopId,plan.duplicate.version,
 shopId,keepId,duplicateId,intent.id,...plan.sourceArgs,plan.redirects.length,redirectJson,shopId,...plan.sourceArgs,
 keepId,duplicateId,plan.mediaState.length,JSON.stringify(plan.mediaState),shopId);
 const statements=[claim,
  stmt(`UPDATE v2_products SET reel_urls_json=?,version=version+1,updated_at=? WHERE id=? AND shop_id=? AND ${fence}`,
   JSON.stringify(plan.preview.reelUrls),stamp,keepId,shopId,...args),
  stmt(`UPDATE v2_products SET status='archived',version=version+1,updated_at=? WHERE id=? AND shop_id=? AND ${fence}`,stamp,duplicateId,shopId,...args),
  stmt(`INSERT INTO v2_product_media(product_id,asset_id,position,alt_text)
   SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.position'),coalesce(json_extract(value,'$.altText'),'')
   FROM json_each(?) WHERE ${fence}`,keepId,JSON.stringify(plan.added),...args),
  stmt(`UPDATE v2_sources AS s SET version=version+1,updated_at=?,metadata_json=json_set(
   CASE WHEN json_valid(metadata_json) AND json_type(metadata_json)='object' THEN metadata_json ELSE '{}' END,
   '$.productLinksExplicit',json('true'),'$.productIds',json_extract(r.value,'$.ids'))
   FROM json_each(?) r WHERE s.id=json_extract(r.value,'$.id') AND s.shop_id=? AND ${fence}`,stamp,redirectJson,shopId,...args),
  stmt(`INSERT INTO v2_collection_products(collection_id,product_id,position)
   SELECT c.collection_id,?,c.position FROM v2_collection_products c WHERE c.product_id=? AND c.collection_id IN (${inCollections})
   AND NOT EXISTS(SELECT 1 FROM v2_collection_products k WHERE k.collection_id=c.collection_id AND k.product_id=?) AND ${fence}`,
   keepId,duplicateId,collectionIds,keepId,...args),
  stmt(`DELETE FROM v2_collection_products WHERE product_id=? AND collection_id IN (${inCollections}) AND ${fence}`,duplicateId,collectionIds,...args),
  stmt(`UPDATE v2_collections SET version=version+1,updated_at=? WHERE shop_id=? AND id IN (${inCollections}) AND ${fence}`,stamp,shopId,collectionIds,...args)
 ];
 if(plan.preview.featured)statements.push(stmt(`UPDATE v2_themes SET config_json=json_set(config_json,'$.featuredProductIds',json(?)),
  version=version+1,updated_at=? WHERE shop_id=? AND ${fence}`,JSON.stringify(plan.featuredIds),stamp,shopId,...args));
 statements.push(sourceIntentReceipt(env,shopId,intent,receiptType,{inputHash:intent.inputHash,keepId,duplicateId},stamp,fence,args));
 const writes=await env.DB.batch(statements);
 if(changed(writes[0])!==1){
  if(await replay())return result(true);
  conflict();
 }
 return result(false);
}
