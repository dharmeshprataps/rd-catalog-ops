/** A new private dress is an explicit, retryable selection from one saved post. */
import {fail,json,textField,first,uuid,nowIso,validId,changed,sha256} from './core.mjs';
import {requireShopEditor} from './auth.mjs';
import {readProduct} from './product-reads.mjs';
import {linkedSourceProducts,readSourceAssetRows,readSourceRow,sourceMetadata} from './source-links.mjs';
import {selectedSourceIds,selectedSourceFence,sourceIntentRecorded,sourceIntentReceipt} from './source-attachment-intents.mjs';

const fence='EXISTS(SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?)';

export async function createSelectedSourceProduct(env,user,shopId,sourceId,data){
 const shop=await requireShopEditor(env,user.id,shopId),assetIds=selectedSourceIds(data),title=textField(data.title,'product title',{min:1,max:180});
 if(!validId(data.coverAssetId)||!assetIds.includes(data.coverAssetId))fail(400,'Choose one selected ready photo as this dress’s cover.','invalid_source_cover');
 const input={sourceId,title,assetIds,coverAssetId:data.coverAssetId,expectedSourceVersion:data.expectedSourceVersion},intent={id:data.requestId.toLowerCase(),input,inputHash:await sha256(JSON.stringify(input))};
 const source=await readSourceRow(env,shopId,sourceId),recorded=()=>sourceIntentRecorded(env,shopId,intent,'source_draft_created','source_create_request_conflict');
 const reply=async(productId,reused)=>{
  if(!validId(productId))fail(503,'This saved draft receipt needs review.','source_receipt_unavailable');
  const product=await readProduct(env,shopId,productId),current=await readSourceRow(env,shopId,sourceId);
  if(!product)fail(404,'Product not found.','product_not_found');
  const sourceState={id:sourceId,version:current.version,productIds:(await linkedSourceProducts(env,shopId,current)).map(product=>product.id)},draftVersion=(await first(env,'SELECT draft_version FROM v2_shops WHERE id=?',shopId)).draft_version;
  await requireShopEditor(env,user.id,shopId);
  return json({product,source:sourceState,draftVersion,requestId:intent.id,reused});
 };
 const prior=await recorded();if(prior)return reply(prior.productId,true);
 if(source.version!==data.expectedSourceVersion)fail(409,'This post changed. Refresh the files before creating a dress.','version_conflict');
 const linked=await linkedSourceProducts(env,shopId,source);
 if(linked.length>=20)fail(429,'This source already links to twenty products. Review its existing links.','source_product_limit');
 if((await first(env,'SELECT COUNT(*) AS count FROM v2_products WHERE shop_id=?',shopId)).count>=500)fail(429,'This shop has reached its limit of five hundred products.','product_limit');
 const selected=new Set(assetIds),media=(await readSourceAssetRows(env,shopId,sourceId)).filter(asset=>selected.has(asset.id));
 if(media.length!==selected.size)fail(400,'Choose only ready files currently saved to this exact post. Refresh before trying again.','invalid_source_selection');
 const photos=media.filter(asset=>asset.kind==='photo'),videos=media.filter(asset=>asset.kind==='video');
 if(!photos.length)fail(400,'Select a ready photo before creating this dress.','image_required');
 if(!photos.some(asset=>asset.id===data.coverAssetId))fail(400,'Choose one selected ready photo as this dress’s cover.','invalid_source_cover');
 if(photos.length>24||videos.length>12)fail(400,'Choose at most 24 photos and 12 videos for this dress.','source_gallery_limit');
 const productId=uuid(),token=uuid(),stamp=nowIso(),args=[shopId,token],selection=selectedSourceFence(shopId,sourceId,media);
 const statements=[
  env.DB.prepare(`UPDATE v2_shops SET draft_version=draft_version+1,mutation_token=?,updated_at=? WHERE id=? AND draft_version=?
   AND EXISTS(SELECT 1 FROM v2_memberships WHERE shop_id=? AND account_id=? AND role IN ('owner','editor'))
   AND EXISTS(SELECT 1 FROM v2_sources WHERE id=? AND shop_id=? AND version=?) AND ${selection.sql}
   AND EXISTS(SELECT 1 FROM v2_assets WHERE id=? AND shop_id=? AND kind='photo' AND validation_status='ready')
   AND (SELECT COUNT(*) FROM v2_products WHERE shop_id=?)<500 AND NOT EXISTS(SELECT 1 FROM v2_products WHERE id=?)
   AND NOT EXISTS(SELECT 1 FROM v2_events WHERE id=?)`)
   .bind(token,stamp,shopId,shop.draft_version,shopId,user.id,sourceId,shopId,source.version,...selection.args,data.coverAssetId,shopId,shopId,productId,intent.id),
  env.DB.prepare(`INSERT INTO v2_products(id,shop_id,title,description,price_minor,currency,price_on_request,sizes_json,colour,fabric,work,availability,status,sort_order,version,cover_asset_id,reel_urls_json,created_at,updated_at)
   SELECT ?,?,?,'',NULL,'INR',1,'[]','','','','','draft',0,1,?,?,?,? WHERE ${fence}`)
   .bind(productId,shopId,title,data.coverAssetId,JSON.stringify([source.canonical_url]),stamp,stamp,...args),
 ];
 for(const [position,asset]of media.entries())statements.push(env.DB.prepare(`INSERT INTO v2_product_media(product_id,asset_id,position) SELECT ?,?,? WHERE ${fence}`).bind(productId,asset.id,position,...args));
 const metadata={...sourceMetadata(source),productIds:[...linked.map(product=>product.id),productId]};
 statements.push(env.DB.prepare(`UPDATE v2_sources SET metadata_json=?,version=version+1,updated_at=? WHERE id=? AND shop_id=? AND version=? AND ${fence}`).bind(JSON.stringify(metadata),stamp,sourceId,shopId,source.version,...args));
 statements.push(sourceIntentReceipt(env,shopId,intent,'source_draft_created',{...input,inputHash:intent.inputHash,productId,selectedAssetIds:media.map(asset=>asset.id)},stamp,fence,args));
 const result=await env.DB.batch(statements);await requireShopEditor(env,user.id,shopId);
 if(changed(result[0])!==1){
  const saved=await recorded();if(saved)return reply(saved.productId,true);
  if((await first(env,'SELECT COUNT(*) AS count FROM v2_products WHERE shop_id=?',shopId)).count>=500)fail(429,'This shop has reached its limit of five hundred products.','product_limit');
  fail(409,'The shop, post or selected files changed. Refresh before creating this dress.','version_conflict');
 }
 return reply(productId,false);
}

