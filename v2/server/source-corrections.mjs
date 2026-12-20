/** Seller corrections change associations only, never product facts or saved originals. */
import {fail,json,readJson,strictObject,first,uuid,nowIso,validId,changed} from './core.mjs';
import {requireShopEditor,SHOP_EDITOR_EXISTS} from './auth.mjs';
import {positiveVersion} from './theme.mjs';
import {linkedSourceProducts,sourceMetadata} from './source-links.mjs';

const fence='EXISTS(SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?)';
async function sourceRow(env,shopId,sourceId){
 const source=await first(env,'SELECT * FROM v2_sources WHERE id=? AND shop_id=?',sourceId,shopId);
 if(!source)fail(404,'Source not found.','source_not_found');
 return source;
}
async function correctionState(env,shopId,source){
 return{id:source.id,version:source.version,productIds:(await linkedSourceProducts(env,shopId,source)).map(product=>product.id)};
}
function correctionReused(source,state,data){
 const receipt=sourceMetadata(source).lastProductCorrection;
 return receipt?.fromProductId===data.fromProductId&&receipt?.toProductId===data.toProductId
  &&receipt?.expectedSourceVersion===data.expectedSourceVersion&&receipt?.resultVersion===data.expectedSourceVersion+1
  &&source.version>=receipt.resultVersion&&!state.productIds.includes(data.fromProductId)
  &&(data.toProductId===null||state.productIds.includes(data.toProductId));
}

export async function correctSourceProduct(request,env,user,shopId,sourceId){
 const shop=await requireShopEditor(env,user.id,shopId);
 const data=strictObject(await readJson(request),['fromProductId','toProductId','expectedSourceVersion']);
 if(!validId(data.fromProductId)||data.toProductId!==null&&!validId(data.toProductId)||data.fromProductId===data.toProductId)
  fail(400,'Choose a linked product and a different saved product, or remove its link.','invalid_source_correction');
 positiveVersion(data.expectedSourceVersion);
 const source=await sourceRow(env,shopId,sourceId),state=await correctionState(env,shopId,source);
 if(correctionReused(source,state,data)){
  await requireShopEditor(env,user.id,shopId);
  return json({source:state,reused:true});
 }
 if(source.version!==data.expectedSourceVersion)fail(409,'This source changed. Refresh its linked products before correcting it.','version_conflict');
 if(!state.productIds.includes(data.fromProductId))fail(409,'This product is no longer linked to the post. Refresh before correcting it.','source_link_conflict');
 if(data.toProductId!==null){
  const target=await first(env,'SELECT id,status FROM v2_products WHERE id=? AND shop_id=?',data.toProductId,shopId);
  if(!target)fail(404,'Product not found.','product_not_found');
  if(target.status==='archived')fail(400,'Restore this product before linking a source to it.','archived_product');
 }
 const productIds=state.productIds.filter(id=>id!==data.fromProductId);
 if(data.toProductId!==null&&!productIds.includes(data.toProductId))productIds.push(data.toProductId);
 const token=uuid(),stamp=nowIso(),metadata={...sourceMetadata(source),productLinksExplicit:true,productIds,
  lastProductCorrection:{...data,resultVersion:source.version+1}};
 const result=await env.DB.batch([
  env.DB.prepare(`UPDATE v2_shops SET draft_version=draft_version+1,mutation_token=?,updated_at=?
   WHERE id=? AND draft_version=? AND ${SHOP_EDITOR_EXISTS}
    AND EXISTS(SELECT 1 FROM v2_sources WHERE id=? AND shop_id=? AND version=?)
    AND EXISTS(SELECT 1 FROM v2_products WHERE id=? AND shop_id=?)
    AND (? IS NULL OR EXISTS(SELECT 1 FROM v2_products WHERE id=? AND shop_id=? AND status<>'archived'))`)
   .bind(token,stamp,shopId,shop.draft_version,shopId,user.id,sourceId,shopId,source.version,
    data.fromProductId,shopId,data.toProductId,data.toProductId,shopId),
  env.DB.prepare(`UPDATE v2_sources SET metadata_json=?,version=version+1,updated_at=?
   WHERE id=? AND shop_id=? AND version=? AND ${fence}`)
   .bind(JSON.stringify(metadata),stamp,sourceId,shopId,source.version,shopId,token),
 ]);
 await requireShopEditor(env,user.id,shopId);
 const current=await sourceRow(env,shopId,sourceId),currentState=await correctionState(env,shopId,current);
 if(changed(result[0])!==1){
  if(correctionReused(current,currentState,data))return json({source:currentState,reused:true});
  fail(409,'The shop, post or linked product changed. Refresh before correcting the link.','version_conflict');
 }
 return json({source:currentState,reused:false});
}
