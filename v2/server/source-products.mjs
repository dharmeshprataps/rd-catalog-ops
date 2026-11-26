import {fail,readJson,strictObject,textField,first,uuid,nowIso} from './core.mjs';
import {handleCatalog} from './catalog.mjs';
import {listSources} from './jobs.mjs';

export async function productFromSource(request,env,user,shopId,sourceId){
 const data=strictObject(await readJson(request),['title']);
 const source=await first(env,'SELECT * FROM v2_sources WHERE id=? AND shop_id=?',sourceId,shopId);if(!source)fail(404,'Source not found.','source_not_found');
 const readProduct=()=>handleCatalog(new Request(request.url,{method:'GET',headers:request.headers}),env,user,shopId,'products/'+sourceId);
 if(await first(env,'SELECT id FROM v2_products WHERE id=? AND shop_id=?',sourceId,shopId))return readProduct();
 const view=await listSources(env,shopId),entry=view.sources.find(s=>s.id===sourceId);if(!entry?.photos.length)fail(400,'Add a usable original photo before creating this product.','image_required');
 const title=textField(data.title??'Imported piece','product title',{min:1,max:180}),stamp=nowIso(),shop=await first(env,'SELECT * FROM v2_shops WHERE id=?',shopId),fence=uuid(),media=[...entry.photos,...entry.videos].slice(0,24);
 const statements=[env.DB.prepare('UPDATE v2_shops SET draft_version=draft_version+1,mutation_token=?,updated_at=? WHERE id=? AND draft_version=? AND EXISTS(SELECT 1 FROM v2_memberships WHERE shop_id=? AND account_id=? AND role IN (\'owner\',\'editor\')) AND (SELECT COUNT(*) FROM v2_assets WHERE shop_id=? AND validation_status=\'ready\' AND id IN(SELECT value FROM json_each(?)))=?').bind(fence,stamp,shopId,shop.draft_version,shopId,user.id,shopId,JSON.stringify(media.map(asset=>asset.id)),media.length),env.DB.prepare("INSERT INTO v2_products(id,shop_id,title,description,price_minor,currency,price_on_request,sizes_json,colour,fabric,work,availability,status,sort_order,version,cover_asset_id,reel_urls_json,created_at,updated_at) SELECT ?,?,?,'',NULL,'INR',1,'[]','','','','','draft',0,1,?,?,?,? WHERE EXISTS(SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?) ON CONFLICT(id) DO NOTHING").bind(sourceId,shopId,title,entry.photos[0].id,JSON.stringify([entry.url]),stamp,stamp,shopId,fence)];
 for(const [position,asset]of media.entries())statements.push(env.DB.prepare('INSERT INTO v2_product_media(product_id,asset_id,position) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM v2_products WHERE id=? AND shop_id=?) AND EXISTS(SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?) ON CONFLICT(product_id,asset_id) DO NOTHING').bind(sourceId,asset.id,position,sourceId,shopId,shopId,fence));
 let metadata;try{metadata=JSON.parse(source.metadata_json);}catch{metadata={};}metadata.productIds=[sourceId];
 statements.push(env.DB.prepare('UPDATE v2_sources SET metadata_json=?,version=version+1,updated_at=? WHERE id=? AND shop_id=? AND EXISTS(SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?)').bind(JSON.stringify(metadata),stamp,sourceId,shopId,shopId,fence));
 await env.DB.batch(statements);if(!await first(env,'SELECT id FROM v2_products WHERE id=? AND shop_id=?',sourceId,shopId))fail(409,'The shop changed. Refresh and try again.','version_conflict');return readProduct();
}
