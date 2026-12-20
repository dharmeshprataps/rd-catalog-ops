import {fail,json,readJson,strictObject,textField,first,all,uuid,nowIso,validId,changed} from './core.mjs';
import {requireMembership} from './auth.mjs';
import {positiveVersion} from './theme.mjs';
import {handleCatalog} from './catalog.mjs';
import {linkedSourceProducts,readSourceAssets,sourceMetadata} from './source-links.mjs';

const fence='EXISTS(SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?)';
const readySource="(SELECT COUNT(*) FROM v2_source_assets s JOIN v2_assets a ON a.id=s.asset_id WHERE s.source_id=? AND a.shop_id=? AND a.validation_status='ready' AND a.id IN(SELECT value FROM json_each(?)))=?";
const editor=shop=>{if(!['owner','editor'].includes(shop.membership_role))fail(403,'A shop editor is required to add source content.','source_edit_forbidden');};
async function sourceRow(env,shopId,sourceId){const source=await first(env,'SELECT * FROM v2_sources WHERE id=? AND shop_id=?',sourceId,shopId);if(!source)fail(404,'Source not found.','source_not_found');return source;}
const productResponse=(request,env,user,shopId,id)=>handleCatalog(new Request(request.url,{method:'GET',headers:request.headers}),env,user,shopId,'products/'+id);

export async function productFromSource(request,env,user,shopId,sourceId){
 const data=strictObject(await readJson(request),['title']),shop=await requireMembership(env,user.id,shopId),source=await sourceRow(env,shopId,sourceId),linked=await linkedSourceProducts(env,shopId,source);
 if(linked.length===1)return productResponse(request,env,user,shopId,linked[0].id);
 if(linked.length>1)fail(409,'This post is linked to several products. Choose a linked product to open.','source_has_products');
 editor(shop);
 const assets=await readSourceAssets(env,shopId,sourceId),photos=assets.filter(asset=>asset.kind==='photo'),videos=assets.filter(asset=>asset.kind==='video');if(!photos.length)fail(400,'Add a usable original photo before creating this product.','image_required');
 if(photos.length>24||videos.length>12)fail(400,'Choose fewer source photos or videos before creating this product.','source_gallery_limit');
 const title=textField(data.title??'Imported piece','product title',{min:1,max:180}),stamp=nowIso(),token=uuid(),media=[...photos,...videos],ids=JSON.stringify(media.map(asset=>asset.id));
 const statements=[env.DB.prepare(`UPDATE v2_shops SET draft_version=draft_version+1,mutation_token=?,updated_at=? WHERE id=? AND draft_version=? AND EXISTS(SELECT 1 FROM v2_memberships WHERE shop_id=? AND account_id=? AND role IN ('owner','editor')) AND EXISTS(SELECT 1 FROM v2_sources WHERE id=? AND shop_id=? AND version=?) AND NOT EXISTS(SELECT 1 FROM v2_products WHERE id=?) AND ${readySource}`).bind(token,stamp,shopId,shop.draft_version,shopId,user.id,sourceId,shopId,source.version,sourceId,sourceId,shopId,ids,media.length),
 env.DB.prepare(`INSERT INTO v2_products(id,shop_id,title,description,price_minor,currency,price_on_request,sizes_json,colour,fabric,work,availability,status,sort_order,version,cover_asset_id,reel_urls_json,created_at,updated_at) SELECT ?,?,?,'',NULL,'INR',1,'[]','','','','','draft',0,1,?,?,?,? WHERE ${fence}`).bind(sourceId,shopId,title,photos[0].id,JSON.stringify([source.canonical_url]),stamp,stamp,shopId,token)];
 for(const [position,asset]of media.entries())statements.push(env.DB.prepare(`INSERT INTO v2_product_media(product_id,asset_id,position) SELECT ?,?,? WHERE ${fence}`).bind(sourceId,asset.id,position,shopId,token));
 const metadata={...sourceMetadata(source),productIds:[sourceId]};statements.push(env.DB.prepare(`UPDATE v2_sources SET metadata_json=?,version=version+1,updated_at=? WHERE id=? AND shop_id=? AND version=? AND ${fence}`).bind(JSON.stringify(metadata),stamp,sourceId,shopId,source.version,shopId,token));
 const result=await env.DB.batch(statements);
 if(changed(result[0])!==1){const current=await linkedSourceProducts(env,shopId,await sourceRow(env,shopId,sourceId));if(current.length===1)return productResponse(request,env,user,shopId,current[0].id);fail(409,'The shop or source changed. Refresh and try again.','version_conflict');}
 return productResponse(request,env,user,shopId,sourceId);
}

export async function attachSourceToProduct(request,env,user,shopId,sourceId){
 const data=strictObject(await readJson(request),['productId','expectedVersion']);if(!validId(data.productId))fail(400,'Choose a saved product from this shop.','invalid_product');positiveVersion(data.expectedVersion);
 const shop=await requireMembership(env,user.id,shopId);editor(shop);const source=await sourceRow(env,shopId,sourceId),product=await first(env,'SELECT * FROM v2_products WHERE id=? AND shop_id=?',data.productId,shopId);if(!product)fail(404,'Product not found.','product_not_found');
 const linked=await linkedSourceProducts(env,shopId,source);
 const reply=async(reused,addedMedia=0)=>{const response=await productResponse(request,env,user,shopId,product.id),body=await response.json();return json({...body,reused,addedMedia,source:{id:sourceId,productIds:(await linkedSourceProducts(env,shopId,await sourceRow(env,shopId,sourceId))).map(item=>item.id)},draftVersion:(await first(env,'SELECT draft_version FROM v2_shops WHERE id=?',shopId)).draft_version});};
 // The stored relationship is a receipt, not an instruction to restore later seller removals.
 if(linked.some(item=>item.id===product.id))return reply(true);
 if(product.status==='archived')fail(400,'Restore this product before adding source content.','archived_product');
 if(product.version!==data.expectedVersion)fail(409,'This product changed. Refresh before adding content.','version_conflict');
 if(linked.length>=20)fail(429,'This source already links to twenty products. Review its existing links.','source_product_limit');
 const incoming=await readSourceAssets(env,shopId,sourceId);if(!incoming.length)fail(400,'This post has no usable saved media yet.','source_media_unavailable');
 const existing=await all(env,'SELECT a.id,a.kind,a.shop_id,m.position FROM v2_product_media m JOIN v2_assets a ON a.id=m.asset_id WHERE m.product_id=? ORDER BY m.position,a.id',product.id);if(existing.some(asset=>asset.shop_id!==shopId))fail(409,'The existing gallery needs review before adding content.','foreign_media');
 const have=new Set(existing.map(asset=>asset.id)),added=incoming.filter(asset=>!have.has(asset.id)),combined=[...existing,...added];if(combined.filter(asset=>asset.kind==='photo').length>24||combined.filter(asset=>asset.kind==='video').length>12||combined.length>36)fail(400,'This would exceed the gallery limit of 24 photos and 12 videos.','source_gallery_limit');
 let urls;try{urls=JSON.parse(product.reel_urls_json);}catch{}if(!Array.isArray(urls)||urls.some(url=>typeof url!=='string'))fail(409,'Review the product links before adding this post.','invalid_reels');if(!urls.includes(source.canonical_url))urls=[...urls,source.canonical_url];if(urls.length>12)fail(400,'Remove an original Instagram link before adding another post. The limit is twelve.','source_reel_limit');
 const metadata={...sourceMetadata(source),productIds:[...linked.map(item=>item.id),product.id]},token=uuid(),stamp=nowIso(),ids=JSON.stringify(incoming.map(asset=>asset.id)),args=[shopId,token];
 const statements=[env.DB.prepare(`UPDATE v2_shops SET draft_version=draft_version+1,mutation_token=?,updated_at=? WHERE id=? AND draft_version=? AND EXISTS(SELECT 1 FROM v2_memberships WHERE shop_id=? AND account_id=? AND role IN ('owner','editor')) AND EXISTS(SELECT 1 FROM v2_products WHERE id=? AND shop_id=? AND version=? AND status<>'archived') AND EXISTS(SELECT 1 FROM v2_sources WHERE id=? AND shop_id=? AND version=?) AND ${readySource}`).bind(token,stamp,shopId,shop.draft_version,shopId,user.id,product.id,shopId,data.expectedVersion,sourceId,shopId,source.version,sourceId,shopId,ids,incoming.length),
 env.DB.prepare(`UPDATE v2_products SET reel_urls_json=?,version=version+1,updated_at=? WHERE id=? AND shop_id=? AND ${fence}`).bind(JSON.stringify(urls),stamp,product.id,shopId,...args)];
 const start=existing.length?Math.max(...existing.map(asset=>asset.position))+1:0;for(const [index,asset]of added.entries())statements.push(env.DB.prepare(`INSERT INTO v2_product_media(product_id,asset_id,position) SELECT ?,?,? WHERE ${fence}`).bind(product.id,asset.id,start+index,...args));
 statements.push(env.DB.prepare(`UPDATE v2_sources SET metadata_json=?,version=version+1,updated_at=? WHERE id=? AND shop_id=? AND version=? AND ${fence}`).bind(JSON.stringify(metadata),stamp,sourceId,shopId,source.version,...args));
 const result=await env.DB.batch(statements);if(changed(result[0])!==1){if((await linkedSourceProducts(env,shopId,await sourceRow(env,shopId,sourceId))).some(item=>item.id===product.id))return reply(true);fail(409,'The product, source or its media changed. Refresh before trying again.','version_conflict');}
 return reply(false,added.length);
}
