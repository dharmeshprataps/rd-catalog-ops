/** V2 identity is independent of legacy Sites identity and v1 account cookies. */
import {fail,json,errorResponse,strictObject,textField,sameOrigin,readJson,first,all,changed,uuid,sha256,hex,epoch,nowIso,parseCookie,validId} from './core.mjs';

import {DEFAULT_THEME} from './config.mjs';
import {isShopAddress,SHOP_ADDRESS_MIN,SHOP_ADDRESS_MAX} from '../shared/shop-address.mjs';
export {DEFAULT_THEME} from './config.mjs';

const SESSION='__Host-rdai_v2_session',INVITATION='__Host-rdai_v2_invitation';
const SESSION_MS=7*86400000,INVITE_MS=7*86400000,PENDING_MS=30*60000,ITERATIONS=100000;
const TOKEN=/^[a-f0-9]{64}$/,encoder=new TextEncoder();
const randomToken=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
const cookie=(name,value,seconds)=>`${name}=${value}; Path=/; Max-Age=${Math.max(0,Math.floor(seconds))}; Secure; HttpOnly; SameSite=Lax`;
const clearPending=()=>cookie(INVITATION,'',0);
const accountView=row=>({id:row.id,email:row.email,displayName:row.display_name});

function configured(env){if(!env.DB?.prepare||!env.DB?.batch)fail(503,'Seller sign-in is temporarily unavailable.','auth_unavailable');}
export function emailAddress(value){
  const email=textField(value,'email',{min:3,max:254}).toLowerCase();
  if(!/^[-a-z0-9.!#$%&'*+/=?^_`{|}~]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/.test(email))fail(400,'Enter a valid email address.','invalid_email');
  return email;
}
function passwordInput(value){
  if(typeof value!=='string'||value.length<8||value.length>128||encoder.encode(value).length>256||/[\u0000-\u001f\u007f]/.test(value))fail(400,'Use a password of 8–128 characters.','invalid_password');
  return value;
}
export function shopSlug(value){
  if(!isShopAddress(value))fail(400,`Use a shop address of ${SHOP_ADDRESS_MIN}–${SHOP_ADDRESS_MAX} lowercase letters, numbers or hyphens. Start and end with a letter or number.`,'invalid_slug');
  return value;
}
export function shopView(row){return{id:row.id,slug:row.slug,name:row.name,instagramHandle:row.instagram_handle,whatsappNumber:row.whatsapp_number,description:row.description,logoAssetId:row.logo_asset_id,heroAssetId:row.hero_asset_id,draftVersion:row.draft_version,publishedRevisionId:row.published_revision_id,createdAt:row.created_at,updatedAt:row.updated_at};}
const assignedShopView=row=>({...shopView(row),membershipRole:row.membership_role});
export async function listShops(env,accountId){return(await all(env,'SELECT s.*,m.role AS membership_role FROM v2_shops s JOIN v2_memberships m ON m.shop_id=s.id WHERE m.account_id=? ORDER BY m.created_at,s.slug,s.id LIMIT 100',accountId)).map(assignedShopView);}
async function view(env,user,selectedShopId,selectedSlug,{explicitSelection=false}={}){
 const shops=await listShops(env,user.id);
 let selected=shops.find(shop=>selectedShopId?shop.id===selectedShopId:shop.slug===selectedSlug);
 if(!selected&&(selectedShopId||selectedSlug)){
  // Private invitations can assign additional shops beyond the bounded switcher.
  const field=selectedShopId?'id':'slug';
  const row=await first(env,`SELECT s.*,m.role AS membership_role FROM v2_shops s JOIN v2_memberships m ON m.shop_id=s.id
   WHERE m.account_id=? AND s.${field}=?`,user.id,selectedShopId||selectedSlug);
  if(row){
   selected=assignedShopView(row);
   if(shops.length===100)shops.pop();
   shops.push(selected);
  }
 }
 return {user,shops,shop:selected||(!explicitSelection?shops[0]:null)||null};
}

export async function onboardingDirectory(env,accountId,params){
 const value=params.get('page')??'1';
 if(!/^[1-9]\d{0,8}$/.test(value)||params.getAll('page').length>1)
  fail(400,'Choose a valid page of shops.','invalid_page');
 // Count and clamp in the same read, including when the last membership disappears.
 const rows=await all(env,`WITH assigned AS (
    SELECT s.id,s.slug,s.name,m.role FROM v2_memberships m
    JOIN v2_shops s ON s.id=m.shop_id WHERE m.account_id=?
  ), totals AS (SELECT COUNT(*) AS total FROM assigned),
  bounds AS (SELECT total,MAX(1,(total+2)/3) AS pages FROM totals),
  paging AS (SELECT total,pages,MIN(?,pages) AS page FROM bounds),
  visible AS (SELECT * FROM assigned ORDER BY name COLLATE NOCASE,slug,id
    LIMIT 3 OFFSET (SELECT (page-1)*3 FROM paging))
  SELECT visible.*,paging.total,paging.pages,paging.page FROM paging LEFT JOIN visible ON 1
  ORDER BY visible.name COLLATE NOCASE,visible.slug,visible.id`,accountId,Number(value));
 const {total,pages,page}=rows[0];
 return {shops:rows.filter(row=>row.id).map(({id,slug,name,role})=>({id,slug,name,role})),
  page,totalPages:pages,totalShops:total};
}
async function derive(password,salt){const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:new Uint8Array(salt.match(/../g).map(value=>parseInt(value,16))),iterations:ITERATIONS},key,256));}
async function passwordHash(password){const salt=hex(crypto.getRandomValues(new Uint8Array(16)));return`pbkdf2-sha256:${ITERATIONS}:${salt}:${await derive(password,salt)}`;}
async function passwordMatches(password,stored){const match=/^pbkdf2-sha256:100000:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(stored||'');const actual=await derive(password,match?.[1]||'0'.repeat(32)),expected=match?.[2]||'0'.repeat(64);let difference=match?0:1;for(let i=0;i<actual.length;i++)difference|=actual.charCodeAt(i)^expected.charCodeAt(i);return difference===0;}
async function cleanup(env,now){await env.DB.batch([env.DB.prepare('DELETE FROM v2_sessions WHERE token_hash IN (SELECT token_hash FROM v2_sessions WHERE expires_at<=? ORDER BY expires_at LIMIT 100)').bind(now),env.DB.prepare('DELETE FROM v2_auth_limits WHERE key IN (SELECT key FROM v2_auth_limits WHERE expires_at<=? ORDER BY expires_at LIMIT 100)').bind(now)]);}
async function rateLimit(request,env,email,action,now){
 const window=action==='signup'?3600000:900000,start=Math.floor(now/window)*window,ip=request.headers.get('cf-connecting-ip')||'unknown',salt=env.CATALOG_V2_WORKER_SECRET||env.TRYON_BRIDGE_SECRET||new URL(request.url).origin;
 const scopes=action==='signup'?[['email',email,5],['ip',ip,30],['global','all',100]]:[['email',email,15],['ip',ip,100],['global','all',1000]];
 const statements=[];for(const[kind,value,cap]of scopes){const key=await sha256(`${salt}:${action}:${kind}:${start}:${value}`);statements.push(env.DB.prepare('INSERT INTO v2_auth_limits(key,window_start,count,expires_at) VALUES(?,?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 WHERE count<?').bind(key,start,start+window,cap));}
 const results=await env.DB.batch(statements);if(results.some(value=>changed(value)!==1))fail(429,'Too many sign-in attempts. Please try again later.','auth_rate_limited');
}
export async function resolveUser(request,env={},options={}){
 const token=parseCookie(request,SESSION);if(!TOKEN.test(token||'')||!env.DB?.prepare)return null;
 const account=await first(env,'SELECT a.id,a.email,a.display_name FROM v2_sessions s JOIN v2_accounts a ON a.id=s.account_id WHERE s.token_hash=? AND s.expires_at>?',await sha256(token),epoch(options));return account?accountView(account):null;
}
export async function requireUser(request,env,options={}){const user=await resolveUser(request,env,options);if(!user)fail(401,'Sign in to manage your shop.','sign_in_required');return user;}
export async function requireMembership(env,accountId,shopId){
 if(!validId(shopId))fail(404,'This shop is not available to your account.','shop_not_found');
 const shop=await first(env,'SELECT s.*,m.role AS membership_role FROM v2_shops s JOIN v2_memberships m ON m.shop_id=s.id WHERE s.id=? AND m.account_id=?',shopId,accountId);
 if(!shop)fail(404,'This shop is not available to your account.','shop_not_found');return shop;
}
// Bind the shop ID then the acting account ID at the mutation itself.
export const SHOP_EDITOR_EXISTS = "EXISTS (SELECT 1 FROM v2_memberships WHERE shop_id=? AND account_id=? AND role IN ('owner','editor'))";
export function assertShopEditor(shop){
 if(!['owner','editor'].includes(shop.membership_role))
  fail(403,'An owner or editor is required to change this shop.','shop_edit_forbidden');
 return shop;
}
export async function requireShopEditor(env,accountId,shopId){
 return assertShopEditor(await requireMembership(env,accountId,shopId));
}
async function sessionStatements(request,env,userId,now){
 const token=randomToken(),statements=[env.DB.prepare('DELETE FROM v2_sessions WHERE token_hash IN (SELECT token_hash FROM v2_sessions WHERE account_id=? ORDER BY created_at DESC,token_hash LIMIT -1 OFFSET 9)').bind(userId)];
 const previous=parseCookie(request,SESSION);if(TOKEN.test(previous||''))statements.push(env.DB.prepare('DELETE FROM v2_sessions WHERE token_hash=?').bind(await sha256(previous)));
 statements.push(env.DB.prepare('INSERT INTO v2_sessions(token_hash,account_id,created_at,expires_at) VALUES(?,?,?,?)').bind(await sha256(token),userId,now,now+SESSION_MS));return{statements,cookie:cookie(SESSION,token,SESSION_MS/1000)};
}
function withCookies(data,status,cookies){const response=json(data,status);for(const value of cookies)response.headers.append('set-cookie',value);return response;}
function shopStatements(env,{id,slug,name,accountId,time,theme=DEFAULT_THEME}){return[
 env.DB.prepare('INSERT INTO v2_shops(id,slug,name,instagram_handle,whatsapp_number,description,draft_version,created_at,updated_at) VALUES(?,?,?,?,?,?,1,?,?)').bind(id,slug,name,'','','',time,time),
 env.DB.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'owner',?)").bind(id,accountId,time),
 env.DB.prepare('INSERT INTO v2_themes(shop_id,config_json,version,updated_at) VALUES(?,?,1,?)').bind(id,JSON.stringify(theme),time),
];}
export async function createShop(env,accountId,data={},options={}){
 configured(env);strictObject(data,['name','slug']);const name=textField(data.name??'My shop','shop name',{min:1,max:100}),slug=shopSlug(data.slug??`shop-${uuid().slice(0,12)}`),id=uuid(),time=nowIso(options);
 if((await first(env,'SELECT COUNT(*) AS count FROM v2_memberships WHERE account_id=?',accountId)).count>=20)fail(429,'Your account has reached its shop limit.','shop_limit');
 try{await env.DB.batch(shopStatements(env,{id,slug,name,accountId,time}));}catch(error){if(/unique constraint|constraint failed/i.test(String(error.message)))fail(409,'That shop address is already in use.','slug_in_use');throw error;}
 return shopView(await first(env,'SELECT * FROM v2_shops WHERE id=?',id));
}
async function inviteKey(env){const secret=env.CATALOG_V2_WORKER_SECRET||env.TRYON_BRIDGE_SECRET;if(typeof secret!=='string'||!/^[A-Za-z0-9_-]{48,256}$/.test(secret))fail(503,'Shop invitations are temporarily unavailable.','invites_unavailable');return crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);}
async function inviteToken(env,row){return hex(await crypto.subtle.sign('HMAC',await inviteKey(env),encoder.encode(`v2-invite:${row.id}:${row.request_id}:${row.input_hash}`)));}
export async function createInvitation(env,data,options={}){
 configured(env);strictObject(data,['shopId','email','requestId']);if(!validId(data.shopId)||!await first(env,'SELECT id FROM v2_shops WHERE id=?',data.shopId))fail(404,'Shop not found.','shop_not_found');
 const email=emailAddress(data.email),requestId=data.requestId??uuid();if(!validId(requestId))fail(400,'Use a valid invitation request ID.','invalid_request_id');
 const inputHash=await sha256(JSON.stringify([data.shopId,email])),now=epoch(options);let row=await first(env,'SELECT * FROM v2_invitations WHERE request_id=?',requestId);
 if(row&&row.input_hash!==inputHash)fail(409,'This invitation request already has different details.','invitation_conflict');
 if(!row){row={id:uuid(),request_id:requestId,input_hash:inputHash,shop_id:data.shopId,email,created_at:now,expires_at:now+INVITE_MS};const token=await inviteToken(env,row);await env.DB.batch([env.DB.prepare('UPDATE v2_invitations SET revoked_at=? WHERE shop_id=? AND email=? AND consumed_by IS NULL AND revoked_at IS NULL AND request_id!=?').bind(now,data.shopId,email,requestId),env.DB.prepare('INSERT INTO v2_invitations(id,request_id,input_hash,token_hash,shop_id,email,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(request_id) DO NOTHING').bind(row.id,requestId,inputHash,await sha256(token),data.shopId,email,now,now+INVITE_MS)]);row=await first(env,'SELECT * FROM v2_invitations WHERE request_id=?',requestId);}
 if(!row||row.input_hash!==inputHash||row.revoked_at!==null||row.expires_at<=now)fail(410,'This invitation is unavailable. Create a new invitation.','invitation_unavailable');
 const token=await inviteToken(env,row);if(await sha256(token)!==row.token_hash)fail(409,'Create a new invitation after the operator credential changed.','invitation_conflict');
 return{invitation:{id:row.id,email,shopId:row.shop_id,expiresAt:new Date(row.expires_at).toISOString()},token,claimPath:`/v2/seller#invite=${token}`};
}
async function invitationRow(env,token){if(!TOKEN.test(token||''))fail(400,'Open a valid private shop invitation.','invalid_invitation');return first(env,'SELECT * FROM v2_invitations WHERE token_hash=?',await sha256(token));}
function validateInvitation(row,user,now){if(!row||row.email!==user.email||row.revoked_at!==null||row.expires_at<=now||row.consumed_by&&row.consumed_by!==user.id)fail(403,'This invitation is invalid, expired, or belongs to another account.','invitation_unavailable');}
function invitationStatements(env,row,user,now,{newAccount=false}={}){const guard=newAccount?' AND EXISTS(SELECT 1 FROM v2_accounts WHERE id=?)':'';return[
 env.DB.prepare(`INSERT INTO v2_memberships(shop_id,account_id,role,created_at) SELECT shop_id,?,'owner',? FROM v2_invitations WHERE id=? AND email=? AND consumed_by IS NULL AND revoked_at IS NULL AND expires_at>?${guard} ON CONFLICT(shop_id,account_id) DO NOTHING`).bind(user.id,nowIso(now),row.id,user.email,now,...(newAccount?[user.id]:[])),
 env.DB.prepare('UPDATE v2_invitations SET consumed_by=?,consumed_at=? WHERE id=? AND email=? AND consumed_by IS NULL AND revoked_at IS NULL AND expires_at>? AND EXISTS(SELECT 1 FROM v2_memberships WHERE shop_id=v2_invitations.shop_id AND account_id=?)').bind(user.id,now,row.id,user.email,now,user.id),
];}
export async function acceptInvitation(env,user,token,options={}){
 const now=epoch(options),row=await invitationRow(env,token);validateInvitation(row,user,now);
 if(row.consumed_by===user.id){await requireMembership(env,user.id,row.shop_id);return row.shop_id;}
 await env.DB.batch(invitationStatements(env,row,user,now));if((await first(env,'SELECT consumed_by FROM v2_invitations WHERE id=?',row.id))?.consumed_by!==user.id)fail(409,'The invitation changed before it could be accepted.','invitation_conflict');return row.shop_id;
}
async function pendingToken(request,env,now){
 const match=/^([a-f0-9]{64})\.(\d{13})\.([a-f0-9]{64})$/.exec(parseCookie(request,INVITATION)||'');if(!match||Number(match[2])<=now)return undefined;
 const signature=new Uint8Array(match[3].match(/../g).map(value=>parseInt(value,16)));return await crypto.subtle.verify('HMAC',await inviteKey(env),signature,encoder.encode(`v2-pending:${match[1]}.${match[2]}`))?match[1]:undefined;
}
async function requestedToken(request,env,data,now){return data.invitationToken!==undefined?data.invitationToken:pendingToken(request,env,now);}
async function hasPending(request,env,user,now){const token=await pendingToken(request,env,now);if(!token)return false;const row=await invitationRow(env,token);return Boolean(row&&row.revoked_at===null&&row.expires_at>now&&(!row.consumed_by||row.consumed_by===user?.id));}
async function signup(request,env,data,options){
 strictObject(data,['email','password','shopName','slug','invitationToken']);const email=emailAddress(data.email),password=passwordInput(data.password),now=epoch(options),time=nowIso(now);
 await cleanup(env,now);await rateLimit(request,env,email,'signup',now);
 if(await first(env,'SELECT id FROM v2_accounts WHERE email=?',email))fail(409,'An account may already exist. Try signing in.','account_exists');
 const user={id:uuid(),email,displayName:email.split('@')[0].slice(0,80)},hash=await passwordHash(password),token=await requestedToken(request,env,data,now);let invite;
 if(token!==undefined){invite=await invitationRow(env,token);validateInvitation(invite,user,now);}
 const id=invite?.shop_id??uuid(),slug=invite?null:shopSlug(data.slug??`shop-${uuid().slice(0,12)}`),name=invite?null:textField(data.shopName??'My shop','shop name',{min:1,max:100});
 const base='INSERT INTO v2_accounts(id,email,display_name,password_hash,created_at) SELECT ?,?,?,?,?';
 const statements=[invite?env.DB.prepare(base+' WHERE EXISTS(SELECT 1 FROM v2_invitations WHERE id=? AND email=? AND consumed_by IS NULL AND revoked_at IS NULL AND expires_at>?)').bind(user.id,email,user.displayName,hash,now,invite.id,email,now):env.DB.prepare(base).bind(user.id,email,user.displayName,hash,now)];
 if(invite)statements.push(...invitationStatements(env,invite,user,now,{newAccount:true}));else statements.push(...shopStatements(env,{id,slug,name,accountId:user.id,time}));
 const session=await sessionStatements(request,env,user.id,now);statements.push(...session.statements);
 try{await env.DB.batch(statements);}catch(error){if(/unique constraint|constraint failed/i.test(String(error.message)))fail(409,'That email or shop address may already be in use.','registration_conflict');throw error;}
 if(!await first(env,'SELECT id FROM v2_accounts WHERE id=?',user.id)||invite&&(await first(env,'SELECT consumed_by FROM v2_invitations WHERE id=?',invite.id))?.consumed_by!==user.id)fail(409,'Account setup could not finish. Please try again.','registration_conflict');
 return withCookies({...await view(env,user,id),acceptedShopId:invite?id:null},201,[session.cookie,...(invite?[clearPending()]:[])]);
}
async function login(request,env,data,options){
 strictObject(data,['email','password','invitationToken']);const email=emailAddress(data.email),password=passwordInput(data.password),now=epoch(options);await cleanup(env,now);await rateLimit(request,env,email,'login',now);
 const account=await first(env,'SELECT * FROM v2_accounts WHERE email=?',email);if(!await passwordMatches(password,account?.password_hash))fail(401,'Email or password is incorrect.','invalid_credentials');
 const user=accountView(account),token=await requestedToken(request,env,data,now);let selectedShopId;
 if(token!==undefined)selectedShopId=await acceptInvitation(env,user,token,options);
 const session=await sessionStatements(request,env,user.id,now);await env.DB.batch(session.statements);return withCookies({...await view(env,user,selectedShopId),acceptedShopId:selectedShopId??null},200,[session.cookie,...(token!==undefined?[clearPending()]:[])]);
}
export async function handleAuthRequest(request,env={},options={}){
 try{
  configured(env);const path=new URL(request.url).pathname.replace(/^\/api\/v2\//,'').replace(/\/$/,'');
  if(['session','auth/session'].includes(path)&&request.method==='GET'){
   const user=await resolveUser(request,env,options);
   const parameters=new URL(request.url).searchParams,slug=parameters.get('shopSlug');
   const selection=user?await view(env,user,null,isShopAddress(slug)?slug:null,{explicitSelection:parameters.has('shopSlug')}):{user:null,shops:[],shop:null};
   return json({...selection,pendingInvitation:await hasPending(request,env,user,epoch(options))});
  }
  if(request.method!=='POST')fail(405,'Use POST for account changes.','method_not_allowed');sameOrigin(request);const data=await readJson(request,4096),now=epoch(options);
  if(path==='auth/signup')return await signup(request,env,data,options);
  if(path==='auth/login')return await login(request,env,data,options);
  if(path==='auth/logout'){strictObject(data,[]);const token=parseCookie(request,SESSION);if(TOKEN.test(token||''))await runDeleteSession(env,await sha256(token));return withCookies({user:null},200,[cookie(SESSION,'',0),clearPending()]);}
  if(path==='auth/invitation'){
   strictObject(data,['token']);const row=await invitationRow(env,data.token),user=await resolveUser(request,env,options);
   if(!row||row.revoked_at!==null||row.expires_at<=now||row.consumed_by&&row.consumed_by!==user?.id)fail(403,'This invitation is invalid or has expired.','invitation_unavailable');
   const expires=Math.min(now+PENDING_MS,row.expires_at),value=`${data.token}.${expires}`,signature=hex(await crypto.subtle.sign('HMAC',await inviteKey(env),encoder.encode(`v2-pending:${value}`)));
   return withCookies({pendingInvitation:true},200,[cookie(INVITATION,`${value}.${signature}`,(expires-now)/1000)]);
  }
  if(path==='auth/invitation/accept'){strictObject(data,['invitationToken']);const user=await requireUser(request,env,options),token=await requestedToken(request,env,data,now);if(!token)fail(400,'Open your private shop invitation again.','invitation_required');const selected=await acceptInvitation(env,user,token,options);return withCookies(await view(env,user,selected),200,[clearPending()]);}
  fail(404,'Account action not found.','not_found');
 }catch(error){return errorResponse(error);}
}
async function runDeleteSession(env,hash){await env.DB.prepare('DELETE FROM v2_sessions WHERE token_hash=?').bind(hash).run();}
