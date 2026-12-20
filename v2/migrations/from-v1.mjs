/** Explicit operator-only handover. Normal v2 authentication never reads v1 tables. */
import {first,fail,strictObject,textField,validId,uuid,sha256,nowIso} from '../server/core.mjs';
import {DEFAULT_THEME} from '../server/config.mjs';
import {shopView} from '../server/auth.mjs';
export {bootstrapPreview} from './bootstrap-preview.mjs';
import {isShopAddress,SHOP_ADDRESS_MIN,SHOP_ADDRESS_MAX} from '../shared/shop-address.mjs';

export async function migrateOwner(env,data){
 strictObject(data,['legacyAccountId','email','shopName','slug','requestId','profileUrl']);
 if(typeof data.legacyAccountId!=='string'||!/^password:[a-f0-9-]{36}$/.test(data.legacyAccountId)||!validId(data.requestId))fail(400,'Choose an exact existing owner account and migration request.','invalid_migration');
 const email=textField(data.email,'email',{min:3,max:254}).toLowerCase(),name=textField(data.shopName,'shop name',{min:1,max:100}),slug=textField(data.slug,'shop address',{min:SHOP_ADDRESS_MIN,max:SHOP_ADDRESS_MAX});if(!isShopAddress(slug))fail(400,'Choose a valid shop address.','invalid_migration');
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
