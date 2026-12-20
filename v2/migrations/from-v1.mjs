/** Explicit operator-only handover. Normal v2 authentication never reads v1 tables. */
import {first,all,fail,strictObject,textField,validId,uuid,sha256,nowIso} from '../server/core.mjs';
import {DEFAULT_THEME} from '../server/config.mjs';
import {shopView,requireMembership} from '../server/auth.mjs';
import {productFromSource} from '../server/source-products.mjs';
import {handleCatalog} from '../server/catalog.mjs';
import {linkedSourceProducts} from '../server/source-links.mjs';

export async function migrateOwner(env,data){
 strictObject(data,['legacyAccountId','email','shopName','slug','requestId','profileUrl']);
 if(typeof data.legacyAccountId!=='string'||!/^password:[a-f0-9-]{36}$/.test(data.legacyAccountId)||!validId(data.requestId))fail(400,'Choose an exact existing owner account and migration request.','invalid_migration');
 const email=textField(data.email,'email',{min:3,max:254}).toLowerCase(),name=textField(data.shopName,'shop name',{min:1,max:100}),slug=textField(data.slug,'shop address',{min:3,max:60});if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))fail(400,'Choose a valid shop address.','invalid_migration');
 const inputHash=await sha256(JSON.stringify({legacyAccountId:data.legacyAccountId,email,name,slug,profileUrl:data.profileUrl??null}));
 const prior=await first(env,"SELECT * FROM v2_events WHERE id=? AND type='owner_migration'",data.requestId);
 if(prior){const event=JSON.parse(prior.payload_json);if(event.inputHash!==inputHash)fail(409,'This migration request has different input.','migration_conflict');return{migrated:true,shop:shopView(await first(env,'SELECT * FROM v2_shops WHERE id=?',prior.shop_id)),accountId:event.accountId,importJobId:event.importJobId||null};}
 const legacy=await first(env,'SELECT * FROM seller_accounts WHERE id=? AND email=?',data.legacyAccountId,email);if(!legacy||!/^pbkdf2-sha256:100000:[a-f0-9]{32}:[a-f0-9]{64}$/.test(legacy.password_hash))fail(404,'The exact existing owner account was not found.','owner_not_found');
 const accountId=data.legacyAccountId.slice(9),existing=await first(env,'SELECT * FROM v2_accounts WHERE email=?',email);if(existing&&existing.id!==accountId)fail(409,'This email already has an independent v2 account. Use an explicit invitation.','account_conflict');
 const existingId=await first(env,'SELECT email FROM v2_accounts WHERE id=?',accountId);if(existingId&&existingId.email!==email)fail(409,'This identifier belongs to a different account.','account_conflict');
 const existingShop=await first(env,'SELECT id FROM v2_shops WHERE slug=?',slug);if(existingShop)fail(409,'This v2 shop address is already in use.','shop_conflict');
 let profileUrl=null,handle='';if(data.profileUrl){let u;try{u=new URL(data.profileUrl);}catch{fail(400,'Choose a valid profile URL.','invalid_profile');}if(u.protocol!=='https:'||!['www.instagram.com','instagram.com'].includes(u.hostname)||u.username||u.password||u.port||!/^\/[A-Za-z0-9._]{1,30}\/$/.test(u.pathname))fail(400,'Choose a valid profile URL.','invalid_profile');profileUrl='https://www.instagram.com'+u.pathname;handle=u.pathname.split('/')[1];}
 const shopId=uuid(),stamp=nowIso(),importJobId=profileUrl?uuid():null,event={legacyAccountId:data.legacyAccountId,email,accountId,importJobId,inputHash};
 const statements=[env.DB.prepare('INSERT INTO v2_accounts(id,email,display_name,password_hash,created_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING').bind(accountId,email,legacy.display_name,legacy.password_hash,Date.now()),env.DB.prepare('INSERT INTO v2_shops(id,slug,name,instagram_handle,whatsapp_number,description,draft_version,created_at,updated_at) VALUES(?,?,?,?,?,?,1,?,?)').bind(shopId,slug,name,handle,'','A new catalogue preview, built from original source media.',stamp,stamp),env.DB.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'owner',?)").bind(shopId,accountId,stamp),env.DB.prepare('INSERT INTO v2_themes(shop_id,config_json,version,updated_at) VALUES(?,?,1,?)').bind(shopId,JSON.stringify({...DEFAULT_THEME,headline:name,subheading:'Explore the collection.'}),stamp),env.DB.prepare("INSERT INTO v2_events(id,shop_id,type,payload_json,created_at) VALUES(?,?,'owner_migration',?,?)").bind(data.requestId,shopId,JSON.stringify(event),stamp)];
 if(profileUrl)statements.push(env.DB.prepare("INSERT INTO v2_jobs(id,shop_id,kind,status,stage,request_id,input_json,progress_json,attempts,created_at,updated_at) VALUES(?,?,'instagram_import','queued','collect',?,?,'{}',0,?,?)").bind(importJobId,shopId,data.requestId,JSON.stringify({profileUrl,limit:30}),stamp,stamp));
 await env.DB.batch(statements);return{migrated:true,accountId,shop:shopView(await first(env,'SELECT * FROM v2_shops WHERE id=?',shopId)),importJobId};
}

/** Prepare an owner's private demonstration from already verified source media. */
export async function bootstrapPreview(env,data){
 strictObject(data,['shopId','accountId','entries','requestId']);
 if(!validId(data.shopId)||!validId(data.accountId)||!validId(data.requestId)||!Array.isArray(data.entries)||!data.entries.length||data.entries.length>20)fail(400,'Choose a bounded set of existing sources.','invalid_preview');
 const user=await first(env,'SELECT id,email,display_name FROM v2_accounts WHERE id=?',data.accountId);if(!user)fail(404,'Owner account not found.','owner_not_found');const shop=await requireMembership(env,user.id,data.shopId);if(!['owner','editor'].includes(shop.membership_role))fail(403,'A shop editor is required to prepare this preview.','preview_forbidden');
 for(const entry of data.entries){strictObject(entry,['sourceId','title']);if(!validId(entry.sourceId))fail(400,'Choose an existing source.','invalid_source');textField(entry.title,'product title',{min:1,max:180});}
 if(new Set(data.entries.map(entry=>entry.sourceId)).size!==data.entries.length)fail(400,'Choose each source only once.','invalid_preview');
 const digest=await sha256(JSON.stringify(data)),prior=await first(env,'SELECT * FROM v2_events WHERE id=?',data.requestId);
 if(prior){if(prior.type!=='preview_prepared')fail(409,'This request already belongs to another operation.','preview_conflict');const result=JSON.parse(prior.payload_json);if(result.inputHash!==digest)fail(409,'This preview request has different input.','preview_conflict');return result;}
 // Validate the whole selection before creating anything from a later unusable source.
 for(const entry of data.entries){
  const source=await first(env,'SELECT * FROM v2_sources WHERE id=? AND shop_id=?',entry.sourceId,data.shopId);if(!source)fail(404,'Source not found.','source_not_found');
  const linked=await linkedSourceProducts(env,data.shopId,source);if(linked.length>1)fail(409,'Choose a specific product for a source with several linked products.','preview_conflict');if(linked.length===1)continue;
  const media=await all(env,"SELECT a.* FROM v2_source_assets sa JOIN v2_assets a ON a.id=sa.asset_id WHERE sa.source_id=? AND a.shop_id=? AND a.validation_status='ready'",entry.sourceId,data.shopId);
  if(!media.some(asset=>asset.kind==='photo'))fail(400,'Add a usable original photo before preparing this preview.','image_required');
  const evidence=await all(env,"SELECT s.output_json FROM v2_job_stages s JOIN v2_jobs j ON j.id=s.job_id WHERE s.source_id=? AND j.shop_id=? AND s.stage='asset_attestation' AND s.status='complete'",entry.sourceId,data.shopId);
  const attestations=evidence.flatMap(row=>{try{return[JSON.parse(row.output_json)];}catch{return[];}});
  for(const asset of media){
   const direct=asset.provenance==='instagram_original'&&asset.source_post_id===entry.sourceId;
   const attested=attestations.some(proof=>proof.assetId===asset.id&&proof.sha256===asset.sha256&&['instagram_original','video_frame'].includes(proof.provenance));
   const parent=asset.provenance==='video_frame'&&asset.source_post_id===entry.sourceId&&asset.parent_asset_id?await first(env,"SELECT a.* FROM v2_assets a JOIN v2_source_assets sa ON sa.asset_id=a.id WHERE a.id=? AND a.shop_id=? AND sa.source_id=? AND a.kind='video' AND a.validation_status='ready'",asset.parent_asset_id,data.shopId,entry.sourceId):null;
   let frame=false;if(parent){try{frame=JSON.parse(asset.quality_json).parentSha256===parent.sha256&&Number.isFinite(asset.frame_timestamp_ms)&&asset.frame_timestamp_ms>=0&&asset.frame_timestamp_ms<=parent.duration_ms;}catch{/* Invalid evidence is not trusted. */}}
   if(!direct&&!attested&&!frame)fail(400,'Use verified original source media for this preview.','unverified_source');
  }
 }
 const productIds=[];
 for(const entry of data.entries){
  const existing=await first(env,'SELECT id FROM v2_products WHERE id=? AND shop_id=?',entry.sourceId,data.shopId);
  const url=`https://operator.local/api/v2/shops/${data.shopId}/sources/${entry.sourceId}/product`,headers={'content-type':'application/json',origin:'https://operator.local'};
  const response=await productFromSource(new Request(url,{method:'POST',headers,body:JSON.stringify({title:entry.title})}),env,user,data.shopId,entry.sourceId),result=await response.json();
  if(!response.ok||!result.product)fail(409,'The source preview could not be prepared.','preview_conflict');productIds.push(result.product.id);
  if(!existing&&result.product.id===entry.sourceId&&result.product.version===1&&result.product.status==='draft'){const update=await handleCatalog(new Request(url,{method:'PATCH',headers,body:JSON.stringify({expectedVersion:result.product.version,status:'active'})}),env,user,data.shopId,'products/'+result.product.id);if(!update.ok)fail(409,'The preview product changed. Refresh before preparing again.','preview_conflict');}
 }
 const result={prepared:true,shopId:data.shopId,productIds,inputHash:digest};await env.DB.prepare("INSERT INTO v2_events(id,shop_id,type,payload_json,created_at) VALUES(?,?,'preview_prepared',?,?) ON CONFLICT(id) DO NOTHING").bind(data.requestId,data.shopId,JSON.stringify(result),nowIso()).run();return result;
}
