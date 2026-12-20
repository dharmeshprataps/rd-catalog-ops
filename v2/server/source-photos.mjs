/** Explicit seller photo supplementation; never rewrites capture or byte provenance. */
import {fail,json,readJson,strictObject,first,uuid,nowIso,validId,changed} from './core.mjs';
import {requireShopEditor,SHOP_EDITOR_EXISTS} from './auth.mjs';
import {positiveVersion} from './theme.mjs';
import {sourceMetadata,sellerSelectedPhotoIds,SOURCE_MEDIA_PROVENANCE} from './source-links.mjs';
import {hydrateSourceRows} from './source-pagination.mjs';

const fence='EXISTS(SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?)';
const readyPhoto=`kind='photo' AND validation_status='ready' AND provenance IN (${SOURCE_MEDIA_PROVENANCE})`;
const missingPhoto=`NOT EXISTS(SELECT 1 FROM v2_source_assets edge JOIN v2_assets a ON a.id=edge.asset_id AND a.shop_id=?
 WHERE edge.source_id=? AND a.kind='photo' AND a.validation_status='ready' AND a.provenance IN (${SOURCE_MEDIA_PROVENANCE}))`;
async function sourceRow(env,shopId,sourceId){
 const source=await first(env,'SELECT * FROM v2_sources WHERE id=? AND shop_id=?',sourceId,shopId);
 if(!source)fail(404,'Saved post not found.','source_not_found');
 return source;
}
function reused(source,data){
 const receipt=sourceMetadata(source).sellerPhotoAssignment;
 return receipt?.assetId===data.assetId&&receipt.expectedSourceVersion===data.expectedSourceVersion
  &&receipt.resultVersion===data.expectedSourceVersion+1&&source.version>=receipt.resultVersion
  &&sellerSelectedPhotoIds(source).has(data.assetId);
}
async function response(env,user,shopId,source,data,wasReused){
 const [view]=await hydrateSourceRows(env,shopId,[source]);
 await requireShopEditor(env,user.id,shopId);
 if(!view.photos.some(asset=>asset.id===data.assetId&&asset.sourceSelection==='seller_selected'))
  fail(409,'The selected photo changed. Refresh this post and choose a ready photo.','source_photo_conflict');
 return json({source:view,reused:wasReused});
}

export async function supplySourcePhoto(request,env,user,shopId,sourceId){
 const shop=await requireShopEditor(env,user.id,shopId);
 const data=strictObject(await readJson(request),['assetId','expectedSourceVersion','confirmed']);
 if(!validId(data.assetId)||data.confirmed!==true)fail(400,'Confirm one clean saved photo for this exact post.','invalid_source_photo');
 positiveVersion(data.expectedSourceVersion);
 const source=await sourceRow(env,shopId,sourceId),asset=await first(env,'SELECT * FROM v2_assets WHERE id=? AND shop_id=?',data.assetId,shopId);
 if(!asset)fail(404,'Choose a saved photo from this shop.','asset_not_found');
 if(asset.kind!=='photo'||asset.validation_status!=='ready'||!['seller_upload','instagram_original','video_frame'].includes(asset.provenance))
  fail(400,'Choose a ready original photo. Rejected, processing and unsupported media cannot be used.','invalid_source_photo');
 if(reused(source,data))return response(env,user,shopId,source,data,true);
 if(source.version!==data.expectedSourceVersion)fail(409,'This post changed. Refresh and confirm the photo again.','version_conflict');
 if(!await first(env,`SELECT 1 AS missing WHERE ${missingPhoto}`,shopId,sourceId))
  fail(409,'This post already has a usable photo. Refresh its saved media.','source_photo_exists');
 const selectedIds=sellerSelectedPhotoIds(source);
 if(!selectedIds.has(data.assetId)&&selectedIds.size>=1000)fail(429,'Review this post’s previous photo selections before adding another.','source_photo_limit');
 selectedIds.add(data.assetId);
 const stamp=nowIso(),token=uuid(),metadata={...sourceMetadata(source),sellerSelectedPhotoIds:[...selectedIds],
  sellerPhotoAssignment:{assetId:data.assetId,selectedBy:user.id,selectedAt:stamp,expectedSourceVersion:source.version,resultVersion:source.version+1}};
 const result=await env.DB.batch([
  env.DB.prepare(`UPDATE v2_shops SET draft_version=draft_version+1,mutation_token=?,updated_at=?
   WHERE id=? AND draft_version=? AND ${SHOP_EDITOR_EXISTS}
    AND EXISTS(SELECT 1 FROM v2_sources WHERE id=? AND shop_id=? AND version=?)
    AND EXISTS(SELECT 1 FROM v2_assets WHERE id=? AND shop_id=? AND ${readyPhoto}) AND ${missingPhoto}`)
   .bind(token,stamp,shopId,shop.draft_version,shopId,user.id,sourceId,shopId,source.version,data.assetId,shopId,shopId,sourceId),
  env.DB.prepare(`INSERT INTO v2_source_assets(source_id,asset_id,position)
   SELECT ?,?,(SELECT CASE WHEN MAX(position)>=9007199254740991 THEN 9007199254740991 ELSE COALESCE(MAX(position),-1)+1 END FROM v2_source_assets WHERE source_id=?) WHERE ${fence}
   ON CONFLICT(source_id,asset_id) DO NOTHING`).bind(sourceId,data.assetId,sourceId,shopId,token),
  env.DB.prepare(`UPDATE v2_sources SET metadata_json=?,version=version+1,updated_at=?
   WHERE id=? AND shop_id=? AND version=? AND ${fence}`)
   .bind(JSON.stringify(metadata),stamp,sourceId,shopId,source.version,shopId,token),
 ]);
 await requireShopEditor(env,user.id,shopId);
 const current=await sourceRow(env,shopId,sourceId);
 if(changed(result[0])!==1){
  if(reused(current,data))return response(env,user,shopId,current,data,true);
  fail(409,'The shop, post or photo changed. Refresh and confirm your selection again.','version_conflict');
 }
 return response(env,user,shopId,current,data,false);
}
