/** Saved-state setup guidance. Reading this projection never starts work or records completion. */
import {all,first,fail} from './core.mjs';
import {requireMembership} from './auth.mjs';
import {assessPublicationReadiness} from './readiness.mjs';

const COUNTS_SQL = `SELECT
 (SELECT COUNT(*) FROM v2_assets WHERE shop_id=? AND kind='photo' AND validation_status='ready') AS ready_photos,
 (SELECT COUNT(*) FROM v2_assets WHERE shop_id=? AND kind='video' AND validation_status='ready') AS ready_videos,
 (SELECT COUNT(*) FROM v2_sources WHERE shop_id=?) AS sources,
 (SELECT COUNT(*) FROM v2_sources s WHERE s.shop_id=? AND EXISTS(
   SELECT 1 FROM v2_source_assets sa JOIN v2_assets a ON a.id=sa.asset_id
   WHERE sa.source_id=s.id AND a.shop_id=s.shop_id AND a.kind='photo' AND a.validation_status='ready'
 )) AS usable_sources,
 (SELECT COUNT(*) FROM v2_products WHERE shop_id=? AND status!='archived') AS products,
 (SELECT COUNT(*) FROM v2_products WHERE shop_id=? AND status='draft') AS draft_products,
 (SELECT COUNT(*) FROM v2_products WHERE shop_id=? AND status='active') AS active_products,
 (SELECT COUNT(*) FROM v2_jobs WHERE shop_id=? AND kind='instagram_import' AND status IN ('queued','leased')) AS imports_active,
 (SELECT COUNT(*) FROM v2_jobs WHERE shop_id=? AND kind='instagram_import' AND status IN ('blocked','partial','failed')) AS imports_paused`;

function contentAction(counts) {
 if(counts.usableSources)return {view:'imports',label:'Review saved Instagram content'};
 if(counts.importsActive)return {view:'imports',label:'Track your existing import'};
 if(counts.importsPaused)return {view:'imports',label:'Review or resume your existing import'};
 return {view:'media',label:'Upload original photos'};
}

// The overview needs only the selected cover and branding assets. Full galleries,
// garment descriptions, collections and theme settings belong to the storefront.
async function setupReadiness(env,shop) {
 const [products,branding]=await Promise.all([
  all(env,`SELECT p.id,p.title,p.cover_asset_id,a.id AS linked_cover
    FROM v2_products p
    LEFT JOIN v2_product_media m ON m.product_id=p.id AND m.asset_id=p.cover_asset_id
    LEFT JOIN v2_assets a ON a.id=m.asset_id AND a.shop_id=p.shop_id AND a.kind='photo' AND a.validation_status='ready'
    WHERE p.shop_id=? AND p.status='active' ORDER BY p.sort_order,p.created_at,p.id LIMIT 501`,shop.id),
  all(env,"SELECT id FROM v2_assets WHERE shop_id=? AND id IN (?,?) AND kind='photo' AND validation_status='ready'",shop.id,shop.logo_asset_id,shop.hero_asset_id),
 ]);
 if(products.length>500)fail(429,'This shop has reached its 500-product allowance.','product_limit');
 const photo=id=>({id,kind:'photo',validationStatus:'ready'});
 const brandPhoto=id=>branding.some(asset=>asset.id===id)?photo(id):null;
 return assessPublicationReadiness({
  shop:{name:shop.name,whatsappNumber:shop.whatsapp_number,
   logoAssetId:shop.logo_asset_id,logo:brandPhoto(shop.logo_asset_id),
   heroAssetId:shop.hero_asset_id,hero:brandPhoto(shop.hero_asset_id)},
  products:products.map(row=>({id:row.id,title:row.title,coverAssetId:row.cover_asset_id,
   media:row.linked_cover?[photo(row.linked_cover)]:[]})),
 });
}

export async function readOnboarding(env,user,shopId) {
 const shop=await requireMembership(env,user.id,shopId);
 const [readiness,row,draftProduct]=await Promise.all([
  setupReadiness(env,shop),
  first(env,COUNTS_SQL,...Array(9).fill(shop.id)),
  first(env,"SELECT id FROM v2_products WHERE shop_id=? AND status='draft' ORDER BY created_at,id LIMIT 1",shop.id),
 ]);
 // Both the saved draft and role still have to belong to this request's member.
 // Media/import counts are observations of persisted work, not completion flags.
 const current=await requireMembership(env,user.id,shop.id);
 if(current.draft_version!==shop.draft_version)fail(409,'Your shop changed. Refresh its setup overview.','version_conflict');
 const counts=Object.fromEntries([
  ['readyPhotos','ready_photos'],['readyVideos','ready_videos'],['sources','sources'],['usableSources','usable_sources'],
  ['products','products'],['draftProducts','draft_products'],['activeProducts','active_products'],
  ['importsActive','imports_active'],['importsPaused','imports_paused'],
 ].map(([name,key])=>[name,Number(row[key])]));
 const check=id=>readiness.checks.find(item=>item.id===id);
 const named=check('shop_name'),contact=check('whatsapp'),covers=check('covers'),products=check('products'),branding=check('branding');
 const published=Boolean(current.published_revision_id),canEdit=['owner','editor'].includes(current.membership_role);
 const hasContact=named.complete&&contact.complete,hasContent=counts.readyPhotos>0;
 const hasReadyProduct=products.complete&&covers.complete;
 const contactAction=!named.complete?named.actions[0]:contact.actions[0];
 const productAction=!covers.complete?covers.actions[0]:draftProduct?{view:'collection',productId:draftProduct.id,label:'Review your saved draft product'}:counts.usableSources?{view:'imports',label:'Create a product from saved content'}:{view:'collection',...(hasReadyProduct?{}:{field:'add-product'}),label:hasReadyProduct?'Review your products':'Add your first product'};
 const publishAction=!branding.complete?branding.actions[0]:{view:'website',label:published?'Review your website':'Preview and prepare to publish'};
 const steps=[
  {id:'contact',label:'Add your shop and contact details',complete:hasContact,detail:hasContact?'Your shop name and WhatsApp number are saved. This checks the number format, not account ownership.':'Save your shop name and a WhatsApp number with its country code.',action:contactAction},
  {id:'content',label:'Save original product photos',complete:hasContent,detail:hasContent?`${counts.readyPhotos} ready ${counts.readyPhotos===1?'photo is':'photos are'} saved in your library.`:counts.importsActive?'Your existing import is in progress. Saved content stays available.':counts.importsPaused?'An import needs attention. Review saved content or resume it from Imports.':counts.readyVideos?'Videos are saved. Add a ready photo for your product cover.':'Upload an original photo or open Imports to bring in permitted Instagram content.',action:contentAction(counts)},
  {id:'product',label:'Prepare a product for your website',complete:hasReadyProduct,detail:hasReadyProduct?`${counts.activeProducts} ${counts.activeProducts===1?'product has':'products have'} a title and ready photo cover for the website.`:!covers.complete?covers.detail:counts.draftProducts?'Your saved product drafts are private. Choose a photo cover and mark a product ready.':'Create a product from your saved content and mark it ready for the website.',action:productAction},
  {id:'publish',label:'Publish your customer website',complete:published,detail:published?'Customers see your last publication. Saved draft changes stay private until you publish again.':readiness.ready?'Your saved draft is ready to preview and publish.':'Complete the highlighted saved-draft details in Website before publishing.',action:publishAction},
 ];
 return {
  draftVersion:shop.draft_version,published,canEdit,canPublish:canEdit,
  completedCount:steps.filter(step=>step.complete).length,total:4,counts,steps,
  nextAction:steps.find(step=>!step.complete)?.action??null,
  publication:{ready:readiness.ready,blockers:readiness.blockers},
  optional:[
   {id:'appearance',label:'Make the website yours',detail:'Layouts, colours, a logo and a hero image are optional. Selected branding images must be usable before publication.',action:{view:'website',label:'Review website appearance'}},
   {id:'measurements',label:'Add confirmed garment measurements',detail:'Measurements are optional. Add only seller-confirmed values; photos alone do not establish physical dimensions.',action:{view:'collection',label:'Review product measurements'}},
  ],
 };
}
