/** Membership-scoped catalogue commands. Drafts and publications have separate lifecycles. */
import {fail,json,readJson,sameOrigin,first,all,uuid,nowIso} from './core.mjs';
import {assertShopEditor,requireMembership,requireShopEditor,SHOP_EDITOR_EXISTS} from './auth.mjs';
import {themeConfig,themeView,objectKeys,plain,uuidList,positiveVersion} from './theme.mjs';
import {assetView,uploadAsset} from './media.mjs';
import {isShopAddress,SHOP_ADDRESS_MAX} from '../shared/shop-address.mjs';
import {shopView,readCollections,draftSnapshot,publishSnapshot,publicationHistory} from './storefront.mjs';
import {readProduct,readProducts} from './product-reads.mjs';
import {publicationChanges} from './publication-changes.mjs';
import {assessPublicationReadiness} from './readiness.mjs';
import {measurementData,defaultMeasurements} from './measurements.mjs';
import {photoDescription,photoDescriptionView} from './photo-descriptions.mjs';
import {readAssetsWithUsage} from './asset-usage.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const SLUG=/^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/;
const FENCE="EXISTS(SELECT 1 FROM v2_shops WHERE id=? AND mutation_token=?)";
const int=(value,label,min=0,max=1000000)=>{if(!Number.isSafeInteger(value)||value<min||value>max)fail(400,`Use a valid ${label}.`,'invalid_field');return value;};
const memberShopView = row => ({...shopView(row),membershipRole:row.membership_role});
function mutation(env,user,shop,condition='1=1',values=[]){
 const token=uuid(),stamp=nowIso();return{shopId:shop.id,accountId:user.id,token,stamp,args:[shop.id,token],claim:env.DB.prepare(`UPDATE v2_shops SET draft_version=draft_version+1,mutation_token=?,updated_at=? WHERE id=? AND draft_version=? AND ${SHOP_EDITOR_EXISTS} AND ${condition}`).bind(token,stamp,shop.id,shop.draft_version,shop.id,user.id,...values)};
}
async function finish(env,operation,statements){
 let result;
 try{
  result=await env.DB.batch([operation.claim,...statements]);
 }catch(error){
  if(/unique constraint|constraint failed/i.test(String(error?.message)))
   fail(409,'That address is already in use, or this content changed. Please refresh.','version_conflict');
  throw error;
 }
 if(Number(result[0]?.meta?.changes)!==1){
  await requireShopEditor(env,operation.accountId,operation.shopId);
  fail(409,'This content changed. Refresh before saving.','version_conflict');
 }
}
function reelUrls(value){if(!Array.isArray(value)||value.length>12)fail(400,'Use at most twelve original Instagram links.','invalid_reels');const result=value.map(input=>{try{const url=new URL(input);if(url.protocol!=='https:'||!['instagram.com','www.instagram.com'].includes(url.hostname)||url.port||url.username||url.password||!/^\/(p|reel|tv)\/[A-Za-z0-9_-]{5,100}\/?$/.test(url.pathname))throw Error();return`https://www.instagram.com${url.pathname.replace(/\/$/,'')}/`;}catch{fail(400,'Use an original Instagram post or Reel link.','invalid_reels');}});if(new Set(result).size!==result.length)fail(400,'Remove duplicate Instagram links.','invalid_reels');return result;}
async function validateGallery(env,shopId,value,cover,retained=[]){
 if(!Array.isArray(value)||value.length>36)fail(400,'Use at most 36 photos and videos per product.','invalid_gallery');const ids=value.map((entry,index)=>{objectKeys(entry,['assetId','position','altText']);if(!UUID.test(entry.assetId||'')||entry.position!==undefined&&(!Number.isSafeInteger(entry.position)||entry.position<0))fail(400,'Use saved gallery media.','invalid_gallery');return entry.assetId;});uuidList(ids,36);
 const rows=ids.length?await all(env,"SELECT * FROM v2_assets WHERE shop_id=? AND validation_status IN ('ready','pending') AND id IN(SELECT value FROM json_each(?))",shopId,JSON.stringify(ids)):[];
 if(rows.length!==ids.length)fail(400,'Use media uploaded to this shop.','foreign_media');if(rows.filter(row=>row.kind==='photo').length>24||rows.filter(row=>row.kind==='video').length>12)fail(400,'Use at most 24 photos and twelve videos per product.','invalid_gallery');
 const assets=new Map(rows.map(row=>[row.id,row]));
 const actualCover=cover===undefined?ids.find(id=>assets.get(id).kind==='photo'&&assets.get(id).validation_status==='ready')??null:cover;
 if(actualCover!==null&&(!UUID.test(actualCover||'')||!rows.some(row=>row.id===actualCover&&row.kind==='photo'&&row.validation_status==='ready')))fail(400,'Choose a ready gallery photo as the cover.','invalid_cover');
 const previous=new Map(retained.map(row=>[row.asset_id,row.alt_text]));
 const altTexts=value.map(entry=>{
  if(Object.hasOwn(entry,'altText')){
   if(assets.get(entry.assetId).kind!=='photo')fail(400,'Only photos can have a gallery description.','invalid_photo_description');
   return photoDescription(entry.altText);
  }
  return assets.get(entry.assetId).kind==='photo'?photoDescriptionView(previous.get(entry.assetId)):'';
 });
 return{ids,cover:actualCover,altTexts};
}
function assetCondition(gallery,shopId){
 const {ids,cover}=gallery;
 const sql="(SELECT COUNT(*) FROM v2_assets WHERE shop_id=? AND validation_status IN ('ready','pending') AND id IN(SELECT value FROM json_each(?)))=?";
 const values=[shopId,JSON.stringify(ids),ids.length];
 if(cover===null)return{sql,values};
 return{sql:sql+" AND EXISTS(SELECT 1 FROM v2_assets WHERE id=? AND shop_id=? AND kind='photo' AND validation_status='ready')",values:[...values,cover,shopId]};
}
async function productData(env,shop,data,existing){
 const keys=['expectedVersion','title','description','priceMinor','currency','priceOnRequest','sizes','colour','fabric','work','availability','status','sortOrder','media','coverAssetId','reelUrls','measurements'];objectKeys(data,keys);
 const raw=existing?{title:existing.title,description:existing.description,priceMinor:existing.price_minor,currency:existing.currency,priceOnRequest:Boolean(existing.price_on_request),sizes:JSON.parse(existing.sizes_json),colour:existing.colour,fabric:existing.fabric,work:existing.work,availability:existing.availability,status:existing.status,sortOrder:existing.sort_order,reelUrls:JSON.parse(existing.reel_urls_json)}:{title:'',description:'',priceMinor:null,currency:'INR',priceOnRequest:true,sizes:[],colour:'',fabric:'',work:'',availability:'',status:'draft',sortOrder:0,reelUrls:[]};
 for(const key of Object.keys(raw))if(Object.hasOwn(data,key))raw[key]=data[key];
 raw.title=plain(raw.title,'product title',180,{empty:false});raw.description=plain(raw.description,'description',4000);for(const key of ['colour','fabric','work','availability'])raw[key]=plain(raw[key],key,key==='work'?500:180);
 if(raw.priceMinor!==null)int(raw.priceMinor,'price',0,100000000);if(typeof raw.priceOnRequest!=='boolean'||raw.currency!=='INR'||!raw.priceOnRequest&&raw.priceMinor===null)fail(400,'Choose a price or price on request.','invalid_price');
 if(!Array.isArray(raw.sizes)||raw.sizes.length>30)fail(400,'Use a short list of available sizes.','invalid_sizes');raw.sizes=raw.sizes.map(size=>plain(size,'size',40,{empty:false}));if(new Set(raw.sizes).size!==raw.sizes.length)fail(400,'Remove duplicate sizes.','invalid_sizes');
 if(!['draft','active','archived'].includes(raw.status))fail(400,'Choose draft, active or archived.','invalid_status');int(raw.sortOrder,'product order');raw.reelUrls=reelUrls(raw.reelUrls);
 const retained=existing?await all(env,'SELECT m.asset_id,m.alt_text FROM v2_product_media m JOIN v2_products p ON p.id=m.product_id WHERE p.id=? AND p.shop_id=? ORDER BY m.position,m.asset_id',existing.id,shop.id):[];
 let media=data.media;if(media===undefined)media=retained.map(row=>({assetId:row.asset_id}));
 const cover=Object.hasOwn(data,'coverAssetId')?data.coverAssetId:existing?.cover_asset_id;
 const gallery=await validateGallery(env,shop.id,media,cover,retained),measurements=Object.hasOwn(data,'measurements')?measurementData(data.measurements):null;return{...raw,gallery,measurements};
}
function measurementStatement(env,shop,operation,productId,value){
 return env.DB.prepare(`INSERT INTO v2_product_measurements(product_id,data_json,updated_at) SELECT ?,?,? WHERE ${FENCE} AND EXISTS(SELECT 1 FROM v2_products WHERE id=? AND shop_id=?) ON CONFLICT(product_id) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at WHERE ${FENCE} AND EXISTS(SELECT 1 FROM v2_products WHERE id=? AND shop_id=?)`).bind(productId,JSON.stringify(value),operation.stamp,...operation.args,productId,shop.id,...operation.args,productId,shop.id);
}
export async function createProduct(env,user,shopId,data){
 const shop=await requireShopEditor(env,user.id,shopId);
 return insertProduct(env,user,shop,data);
}
async function insertProduct(env,user,shop,data){
 const value=await productData(env,shop,data,null),id=uuid();
 const available=assetCondition(value.gallery,shop.id),op=mutation(env,user,shop,`${available.sql} AND (SELECT COUNT(*) FROM v2_products WHERE shop_id=?)<500`,[...available.values,shop.id]);
 const statement=env.DB.prepare(`INSERT INTO v2_products(id,shop_id,title,description,price_minor,currency,price_on_request,sizes_json,colour,fabric,work,availability,status,sort_order,version,cover_asset_id,reel_urls_json,created_at,updated_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,? WHERE ${FENCE}`).bind(id,shop.id,value.title,value.description,value.priceMinor,value.currency,value.priceOnRequest?1:0,JSON.stringify(value.sizes),value.colour,value.fabric,value.work,value.availability,value.status,value.sortOrder,value.gallery.cover,JSON.stringify(value.reelUrls),op.stamp,op.stamp,...op.args);
 const links=value.gallery.ids.map((assetId,index)=>env.DB.prepare(`INSERT INTO v2_product_media(product_id,asset_id,position,alt_text) SELECT ?,?,?,? WHERE ${FENCE}`).bind(id,assetId,index,value.gallery.altTexts[index],...op.args));
 await finish(env,op,[statement,...links,measurementStatement(env,shop,op,id,value.measurements??defaultMeasurements())]);return{product:await readProduct(env,shop.id,id),draftVersion:shop.draft_version+1};
}
async function updateProduct(env,user,shop,id,data){
 const existing=await first(env,'SELECT * FROM v2_products WHERE id=? AND shop_id=?',id,shop.id);if(!existing)fail(404,'Product not found.','product_not_found');positiveVersion(data.expectedVersion);if(existing.version!==data.expectedVersion)fail(409,'This product changed. Refresh before saving.','version_conflict');
 const value=await productData(env,shop,data,existing),available=assetCondition(value.gallery,shop.id),op=mutation(env,user,shop,`${available.sql} AND EXISTS(SELECT 1 FROM v2_products WHERE id=? AND shop_id=? AND version=?)`,[...available.values,id,shop.id,existing.version]);
 const statement=env.DB.prepare(`UPDATE v2_products SET title=?,description=?,price_minor=?,currency=?,price_on_request=?,sizes_json=?,colour=?,fabric=?,work=?,availability=?,status=?,sort_order=?,cover_asset_id=?,reel_urls_json=?,version=version+1,updated_at=? WHERE id=? AND shop_id=? AND ${FENCE}`).bind(value.title,value.description,value.priceMinor,value.currency,value.priceOnRequest?1:0,JSON.stringify(value.sizes),value.colour,value.fabric,value.work,value.availability,value.status,value.sortOrder,value.gallery.cover,JSON.stringify(value.reelUrls),op.stamp,id,shop.id,...op.args);
 const links=[env.DB.prepare(`DELETE FROM v2_product_media WHERE product_id=? AND ${FENCE}`).bind(id,...op.args),...value.gallery.ids.map((assetId,index)=>env.DB.prepare(`INSERT INTO v2_product_media(product_id,asset_id,position,alt_text) SELECT ?,?,?,? WHERE ${FENCE}`).bind(id,assetId,index,value.gallery.altTexts[index],...op.args))];
 await finish(env,op,[statement,...links,...(value.measurements?[measurementStatement(env,shop,op,id,value.measurements)]:[])]);return{product:await readProduct(env,shop.id,id),draftVersion:shop.draft_version+1};
}
async function saveShop(env,user,shop,data){
 objectKeys(data,['expectedVersion','name','slug','instagramHandle','whatsappNumber','description','logoAssetId','heroAssetId']);positiveVersion(data.expectedVersion);if(data.expectedVersion!==shop.draft_version)fail(409,'Your shop changed. Refresh before saving.','version_conflict');const value=shopView(shop);
 for(const key of ['name','slug','instagramHandle','whatsappNumber','description'])if(Object.hasOwn(data,key))value[key]=plain(data[key],key,key==='description'?2000:key==='name'?100:key==='slug'?SHOP_ADDRESS_MAX:40);
 if(!value.name||!isShopAddress(value.slug))fail(400,'Enter a shop name and a valid lowercase shop address.','invalid_shop');if(shop.published_revision_id&&value.slug!==shop.slug)fail(409,'The shop address stays fixed after its first publication.','published_address');
 value.instagramHandle=value.instagramHandle.replace(/^@/,'');if(value.instagramHandle&&!/^[A-Za-z0-9._]{1,30}$/.test(value.instagramHandle))fail(400,'Enter a valid Instagram handle.','invalid_instagram');value.whatsappNumber=value.whatsappNumber.replace(/[\s()+-]/g,'');if(value.whatsappNumber&&!/^[1-9]\d{7,14}$/.test(value.whatsappNumber))fail(400,'Enter a WhatsApp number including the country code.','invalid_whatsapp');
 for(const key of ['logoAssetId','heroAssetId'])if(Object.hasOwn(data,key)){if(data[key]!==null&&!UUID.test(data[key]||''))fail(400,'Choose a saved branding image.','invalid_branding');value[key]=data[key];}
 const ids=[...new Set([value.logoAssetId,value.heroAssetId].filter(Boolean))],available=ids.length?await all(env,"SELECT id FROM v2_assets WHERE shop_id=? AND kind='photo' AND validation_status='ready' AND id IN(SELECT value FROM json_each(?))",shop.id,JSON.stringify(ids)):[];if(available.length!==ids.length)fail(400,'Choose ready images uploaded to this shop.','foreign_media');
 const op=mutation(env,user,shop,"(SELECT COUNT(*) FROM v2_assets WHERE shop_id=? AND kind='photo' AND validation_status='ready' AND id IN(SELECT value FROM json_each(?)))=?",[shop.id,JSON.stringify(ids),ids.length]);
 await finish(env,op,[env.DB.prepare(`UPDATE v2_shops SET name=?,slug=?,instagram_handle=?,whatsapp_number=?,description=?,logo_asset_id=?,hero_asset_id=? WHERE id=? AND mutation_token=?`).bind(value.name,value.slug,value.instagramHandle,value.whatsappNumber,value.description,value.logoAssetId,value.heroAssetId,shop.id,op.token)]);
 return{shop:memberShopView(await requireMembership(env,user.id,shop.id))};
}
async function saveTheme(env,user,shop,data){
 objectKeys(data,['expectedVersion','config']);positiveVersion(data.expectedVersion);const theme=await first(env,'SELECT * FROM v2_themes WHERE shop_id=?',shop.id);if(!theme||theme.version!==data.expectedVersion)fail(409,'The website settings changed. Refresh before saving.','version_conflict');const config=themeConfig(data.config);
 if(config.featuredProductIds.length){const products=await first(env,'SELECT COUNT(*) AS count FROM v2_products WHERE shop_id=? AND id IN(SELECT value FROM json_each(?))',shop.id,JSON.stringify(config.featuredProductIds));if(products.count!==config.featuredProductIds.length)fail(400,'Choose featured products from this shop.','foreign_product');}
 const op=mutation(env,user,shop,'EXISTS(SELECT 1 FROM v2_themes WHERE shop_id=? AND version=?)',[shop.id,theme.version]);await finish(env,op,[env.DB.prepare(`UPDATE v2_themes SET config_json=?,version=version+1,updated_at=? WHERE shop_id=? AND ${FENCE}`).bind(JSON.stringify(config),op.stamp,shop.id,...op.args)]);
 return{theme:themeView(await first(env,'SELECT * FROM v2_themes WHERE shop_id=?',shop.id)),draftVersion:shop.draft_version+1};
}
async function saveCollection(env,user,shop,id,data){
 objectKeys(data,['expectedVersion','name','slug','coverAssetId','sortOrder','productIds']);const existing=id?await first(env,'SELECT * FROM v2_collections WHERE id=? AND shop_id=?',id,shop.id):null;if(id&&!existing)fail(404,'Collection not found.','collection_not_found');if(existing){positiveVersion(data.expectedVersion);if(existing.version!==data.expectedVersion)fail(409,'This collection changed. Refresh before saving.','version_conflict');}
 const current=existing?(await readCollections(env,shop.id)).find(c=>c.id===id):{name:'',slug:'',coverAssetId:null,sortOrder:0,productIds:[]};const value={...current,...data};value.name=plain(value.name,'collection name',100,{empty:false});value.slug=plain(value.slug,'collection address',64,{empty:false});if(!SLUG.test(value.slug))fail(400,'Use a lowercase collection address.','invalid_collection');int(value.sortOrder,'collection order');uuidList(value.productIds,500,'collection products');if(value.coverAssetId!==null&&!UUID.test(value.coverAssetId||''))fail(400,'Choose a saved collection image.','invalid_cover');
 const products=await first(env,'SELECT COUNT(*) AS count FROM v2_products WHERE shop_id=? AND id IN(SELECT value FROM json_each(?))',shop.id,JSON.stringify(value.productIds));if(products.count!==value.productIds.length)fail(400,'Choose products from this shop.','foreign_product');if(value.coverAssetId&&!await first(env,"SELECT id FROM v2_assets WHERE id=? AND shop_id=? AND kind='photo' AND validation_status='ready'",value.coverAssetId,shop.id))fail(400,'Choose a ready cover from this shop.','foreign_media');
 const op=mutation(env,user,shop,existing?'EXISTS(SELECT 1 FROM v2_collections WHERE id=? AND shop_id=? AND version=?)':'(SELECT COUNT(*) FROM v2_collections WHERE shop_id=?)<100',existing?[id,shop.id,existing.version]:[shop.id]);id??=uuid();
 const statement=existing?env.DB.prepare(`UPDATE v2_collections SET name=?,slug=?,cover_asset_id=?,sort_order=?,version=version+1,updated_at=? WHERE id=? AND shop_id=? AND ${FENCE}`).bind(value.name,value.slug,value.coverAssetId,value.sortOrder,op.stamp,id,shop.id,...op.args):env.DB.prepare(`INSERT INTO v2_collections(id,shop_id,name,slug,cover_asset_id,sort_order,version,created_at,updated_at) SELECT ?,?,?,?,?,?,1,?,? WHERE ${FENCE}`).bind(id,shop.id,value.name,value.slug,value.coverAssetId,value.sortOrder,op.stamp,op.stamp,...op.args);
 const clear=env.DB.prepare(`DELETE FROM v2_collection_products WHERE collection_id=? AND ${FENCE}`).bind(id,...op.args);
 const insert=env.DB.prepare(`INSERT INTO v2_collection_products(collection_id,product_id,position) SELECT ?,value,CAST(key AS INTEGER) FROM json_each(?) WHERE ${FENCE}`).bind(id,JSON.stringify(value.productIds),...op.args);
 await finish(env,op,[statement,clear,insert]);return{collection:(await readCollections(env,shop.id)).find(c=>c.id===id),draftVersion:shop.draft_version+1};
}
export async function handleCatalog(request,env,user,shopId,tail=''){
 if(!user)fail(401,'Sign in to manage your shop.','sign_in_required');const shop=await requireMembership(env,user.id,shopId),path=Array.isArray(tail)?tail.join('/'):tail.replace(/^\/+|\/+$/g,''),method=request.method;
 if(!['GET','HEAD'].includes(method))sameOrigin(request);
 const editData=()=>{
  assertShopEditor(shop);
  return readJson(request);
 };
 if(!path&&method==='GET')return json({shop:memberShopView(shop),theme:themeView(await first(env,'SELECT * FROM v2_themes WHERE shop_id=?',shop.id))});
 if(!path&&method==='PATCH')return json(await saveShop(env,user,shop,await editData()));
 if(path==='assets'&&method==='GET'){
  const options=new URL(request.url).searchParams.getAll('includeUsage');
  if(options.length){
   if(options.length!==1||options[0]!=='1')fail(400,'Use includeUsage=1 once to inspect saved product usage.','invalid_usage_options');
   return json({assets:await readAssetsWithUsage(env,shop.id,user.id)});
  }
  return json({assets:(await all(env,"SELECT * FROM v2_assets WHERE shop_id=? AND validation_status IN ('ready','pending','rejected') ORDER BY created_at DESC,id LIMIT 1000",shop.id)).map(assetView)});
 }
 if(path==='assets'&&method==='POST')return uploadAsset(request,env,shop.id,user.id);
 if(path==='products'&&method==='GET')return json({products:await readProducts(env,shop.id),draftVersion:shop.draft_version});
 if(path==='products'&&method==='POST')return json(await insertProduct(env,user,shop,await editData()),201);
 const product=/^products\/([^/]+)$/.exec(path);if(product&&method==='PATCH')return json(await updateProduct(env,user,shop,product[1],await editData()));
 if(product&&method==='GET'){const item=await readProduct(env,shop.id,product[1]);if(!item)fail(404,'Product not found.','product_not_found');return json({product:item});}
 if(path==='theme'&&method==='GET')return json({theme:themeView(await first(env,'SELECT * FROM v2_themes WHERE shop_id=?',shop.id)),draftVersion:shop.draft_version});
 if(path==='theme'&&method==='PATCH')return json(await saveTheme(env,user,shop,await editData()));
 if(path==='collections'&&method==='GET')return json({collections:await readCollections(env,shop.id),draftVersion:shop.draft_version});
 if(path==='collections'&&method==='POST')return json(await saveCollection(env,user,shop,null,await editData()),201);
 const collection=/^collections\/([^/]+)$/.exec(path);if(collection&&method==='PATCH')return json(await saveCollection(env,user,shop,collection[1],await editData()));
 if(collection&&method==='DELETE'){
  assertShopEditor(shop);
  const data=request.body?await readJson(request):{expectedVersion:Number(new URL(request.url).searchParams.get('expectedVersion'))};objectKeys(data,['expectedVersion']);positiveVersion(data.expectedVersion);const existing=await first(env,'SELECT * FROM v2_collections WHERE id=? AND shop_id=?',collection[1],shop.id);if(!existing)fail(404,'Collection not found.','collection_not_found');if(existing.version!==data.expectedVersion)fail(409,'This collection changed. Refresh before deleting.','version_conflict');const op=mutation(env,user,shop,'EXISTS(SELECT 1 FROM v2_collections WHERE id=? AND shop_id=? AND version=?)',[existing.id,shop.id,existing.version]);await finish(env,op,[env.DB.prepare(`DELETE FROM v2_collection_products WHERE collection_id=? AND ${FENCE}`).bind(existing.id,...op.args),env.DB.prepare(`DELETE FROM v2_collections WHERE id=? AND ${FENCE}`).bind(existing.id,...op.args)]);return json({deleted:true,draftVersion:shop.draft_version+1});
 }
 if(path==='readiness'&&method==='GET'){
  const snapshot=await draftSnapshot(env,shop),videos=await all(env,"SELECT DISTINCT a.id,a.validation_status FROM v2_assets a JOIN v2_product_media m ON m.asset_id=a.id JOIN v2_products p ON p.id=m.product_id AND p.shop_id=a.shop_id WHERE p.shop_id=? AND p.status='active' AND a.kind='video' AND a.validation_status IN ('pending','rejected','uploading')",shop.id);
  if((await first(env,'SELECT draft_version FROM v2_shops WHERE id=?',shop.id))?.draft_version!==shop.draft_version)fail(409,'Your shop changed. Refresh its publication checklist.','version_conflict');
  return json({readiness:{...assessPublicationReadiness(snapshot),draftVersion:shop.draft_version,published:Boolean(shop.published_revision_id),canPublish:['owner','editor'].includes(shop.membership_role),optionalVideos:{pending:videos.filter(video=>['pending','uploading'].includes(video.validation_status)).length,rejected:videos.filter(video=>video.validation_status==='rejected').length}}});
 }
 if(path==='preview'&&method==='GET')return json({storefront:await draftSnapshot(env,shop),draftVersion:shop.draft_version});
 if(path==='publish'&&method==='POST')return json(await publishSnapshot(env,user,shop,await editData()));
 if(path==='publication-changes'&&method==='GET')return json({changes:await publicationChanges(env,shop,user.id)});
 if(path==='publications'&&method==='GET')return json({publications:await publicationHistory(env,shop.id)});
 if(path==='publications/rollback'&&method==='POST')return json(await publishSnapshot(env,user,shop,await editData(),{restore:true}));
 fail(404,'This catalogue action was not found.','not_found');
}
