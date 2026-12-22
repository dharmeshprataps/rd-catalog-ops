/** First-party seller accounts. A password authenticates an account, not a shop. */
import { CatalogError, fail, strictObject } from './catalog-commands.mjs';

const SESSION_COOKIE='__Host-rdai_session';
const MODE_COOKIE='__Host-rdai_auth_mode';
const INVITE_COOKIE='__Host-rdai_invite';
const SESSION_TTL=7*86400000;
const INVITE_TTL=7*86400000;
const PENDING_INVITE_TTL=30*60000;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TOKEN=/^[a-f0-9]{64}$/;
const ITERATIONS=100000;
const encoder=new TextEncoder();
const first=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).first();
const changes=result=>Number(result?.meta?.changes??0);
const instant=value=>Number(new Date(typeof value==='function'?value():value??Date.now()));
const hex=value=>Array.from(new Uint8Array(value),byte=>byte.toString(16).padStart(2,'0')).join('');
const randomToken=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
const digest=async value=>hex(await crypto.subtle.digest('SHA-256',encoder.encode(value)));
const userView=row=>({id:row.id,displayName:row.display_name,email:row.email,method:'password'});
const json=(value,status=200,cookies=[])=>{
  const headers=new Headers({'cache-control':'private, no-store','content-type':'application/json; charset=utf-8','x-content-type-options':'nosniff','referrer-policy':'no-referrer'});
  for(const cookie of cookies)headers.append('set-cookie',cookie);
  return new Response(JSON.stringify(value),{status,headers});
};
function configured(env){if(!env.DB?.prepare||!env.DB?.batch)fail(503,'Seller sign-in is temporarily unavailable.');}
function emailAddress(value){
  if(typeof value!=='string')fail(400,'Enter a valid email address.');
  const email=value.trim().toLowerCase();
  if(email.length>254||!/^[-a-z0-9.!#$%&'*+/=?^_`{|}~]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/.test(email))fail(400,'Enter a valid email address.');
  return email;
}
function passwordInput(value){
  if(typeof value!=='string'||value.length<8||value.length>128||encoder.encode(value).length>256||/[\u0000-\u001f\u007f]/.test(value))fail(400,'Use a password of 8–128 characters.');
  return value;
}
function requestOrigin(request){
  if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site')fail(403,'Sign in from this website.');
}
async function body(request){
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))fail(415,'Send JSON for this request.');
  const declared=request.headers.get('content-length');if(declared&&(!/^\d+$/.test(declared)||Number(declared)>4096))fail(413,'The sign-in request is too large.');
  const reader=request.body?.getReader();if(!reader)fail(400,'Enter your sign-in details.');
  const chunks=[];let size=0;
  try{for(;;){const{done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();fail(413,'The sign-in request is too large.');}chunks.push(value);}}finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  let data;try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{fail(400,'Invalid sign-in details.');}
  return data;
}
function cookie(request,name){
  const raw=request.headers.get('cookie')||'';
  if(raw.length>8192)return {present:true,value:null};
  const values=raw.split(';').map(value=>value.trim()).filter(value=>value.startsWith(`${name}=`)).map(value=>value.slice(name.length+1));
  return {present:values.length>0,value:values.length===1?values[0]:null};
}
const setCookie=(name,value,seconds)=>`${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
const modeCookie=()=>setCookie(MODE_COOKIE,'local',365*86400);
const clearInviteCookie=()=>setCookie(INVITE_COOKIE,'',0);
async function invitationKey(env){
  if(typeof env.TRYON_BRIDGE_SECRET!=='string'||!/^[A-Za-z0-9_-]{48,256}$/.test(env.TRYON_BRIDGE_SECRET))fail(503,'Private shop access is not configured.');
  return crypto.subtle.importKey('raw',encoder.encode(env.TRYON_BRIDGE_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
async function pendingInviteCookie(env,token,expires,now){
  const value=`${token}.${expires}`,signature=hex(await crypto.subtle.sign('HMAC',await invitationKey(env),encoder.encode(`pending-invite:v1:${value}`)));
  return setCookie(INVITE_COOKIE,`${value}.${signature}`,Math.max(1,Math.ceil((expires-now)/1000)));
}
async function cookieInvitationToken(request,env,now){
  const value=cookie(request,INVITE_COOKIE).value;
  const match=/^([a-f0-9]{64})\.(\d{13})\.([a-f0-9]{64})$/.exec(value||'');
  if(!match||Number(match[2])<=now||Number(match[2])>now+PENDING_INVITE_TTL)return undefined;
  const signature=new Uint8Array(match[3].match(/../g).map(value=>Number.parseInt(value,16)));
  const valid=await crypto.subtle.verify('HMAC',await invitationKey(env),signature,encoder.encode(`pending-invite:v1:${match[1]}.${match[2]}`));
  return valid?match[1]:undefined;
}
async function requestedInvitation(request,env,data,now){
  return data.inviteToken!==undefined?data.inviteToken:cookieInvitationToken(request,env,now);
}
function sitesIdentity(request){
  const id=request.headers.get('oai-authenticated-user-id');
  if(!id||id.length>256||id.startsWith('password:')||/[\u0000-\u001f\u007f]/.test(id))return null;
  let email='';try{email=emailAddress(request.headers.get('oai-authenticated-user-email'));}catch{/* A verified ID can exist without a display email. */}
  return {id,displayName:email.split('@')[0].replace(/[<>\u0000-\u001f\u007f]/g,'').slice(0,80)||'Seller',email,method:'sites'};
}

/** An explicit expired/invalid local session never falls through to another account. */
export async function resolveSellerIdentity(request,env={},options={}){
  const session=cookie(request,SESSION_COOKIE),mode=cookie(request,MODE_COOKIE);
  if(!session.present)return mode.present?null:sitesIdentity(request);
  if(!TOKEN.test(session.value||'')||!env.DB?.prepare)return null;
  const now=instant(options.now);
  const row=await first(env,'SELECT a.id,a.email,a.display_name FROM seller_sessions s JOIN seller_accounts a ON a.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?',await digest(session.value),now);
  return row?userView(row):null;
}

async function derive(password,salt){
  const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:new Uint8Array(salt.match(/../g).map(value=>Number.parseInt(value,16))),iterations:ITERATIONS},key,256));
}
async function passwordHash(password){const salt=hex(crypto.getRandomValues(new Uint8Array(16)));return `pbkdf2-sha256:${ITERATIONS}:${salt}:${await derive(password,salt)}`;}
async function verifyPassword(password,stored){
  const match=/^pbkdf2-sha256:100000:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(stored||'');
  const expected=match?.[2]||'0'.repeat(64),actual=await derive(password,match?.[1]||'0'.repeat(32));
  let difference=match?0:1;for(let index=0;index<actual.length;index++)difference|=actual.charCodeAt(index)^expected.charCodeAt(index);
  return difference===0;
}
async function cleanup(env,now){
  await env.DB.batch([
    env.DB.prepare('DELETE FROM seller_sessions WHERE token_hash IN (SELECT token_hash FROM seller_sessions WHERE expires_at<=? ORDER BY expires_at LIMIT 100)').bind(now),
    env.DB.prepare('DELETE FROM seller_auth_rate_limits WHERE key IN (SELECT key FROM seller_auth_rate_limits WHERE expires_at<=? ORDER BY expires_at LIMIT 100)').bind(now),
  ]);
}
async function limitAttempts(request,env,email,action,now){
  const ip=request.headers.get('cf-connecting-ip')||'unattributed';
  const salt=env.TRYON_BRIDGE_SECRET||new URL(request.url).origin;
  const window=action==='signup'?3600000:900000;
  const start=Math.floor(now/window)*window;
  const caps=action==='signup'?[['email',email,5],['ip',ip,15],['global','all',60]]:[['email',email,12],['ip',ip,60],['global','all',500]];
  const statements=[];
  for(const [kind,value,max]of caps){
    const key=await digest(`${salt}:${action}:${kind}:${start}:${value}`);
    statements.push(env.DB.prepare('INSERT INTO seller_auth_rate_limits(key,window_start,count,expires_at) VALUES(?,?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 WHERE count<?').bind(key,start,start+window,max));
  }
  const result=await env.DB.batch(statements);if(result.some(value=>changes(value)!==1))fail(429,'Too many sign-in attempts. Please try again later.');
}
async function startSession(request,env,user,now,expectedHash){
  const token=randomToken(),hash=await digest(token),old=cookie(request,SESSION_COOKIE);
  const statements=[env.DB.prepare('DELETE FROM seller_sessions WHERE token_hash IN (SELECT token_hash FROM seller_sessions WHERE user_id=? ORDER BY created_at DESC LIMIT -1 OFFSET 9)').bind(user.id)];
  if(TOKEN.test(old.value||''))statements.push(env.DB.prepare('DELETE FROM seller_sessions WHERE token_hash=?').bind(await digest(old.value)));
  statements.push(env.DB.prepare('INSERT INTO seller_sessions(token_hash,user_id,created_at,expires_at) SELECT ?,id,?,? FROM seller_accounts WHERE id=? AND password_hash=?').bind(hash,now,now+SESSION_TTL,user.id,expectedHash));
  const results=await env.DB.batch(statements);
  if(changes(results.at(-1))!==1)fail(401,'Sign in again with your current password.');
  return [setCookie(SESSION_COOKIE,token,SESSION_TTL/1000),modeCookie()];
}

function validInvite(row,user,now){
  if(!row||row.email!==user.email||row.revoked_at!==null&&row.revoked_at!==undefined||row.expires_at<=now)fail(403,'This shop access link is invalid or has expired.');
  if(row.consumed_by&&row.consumed_by!==user.id)fail(403,'This shop access link has already been used.');
}
function grantStatements(env,row,user,now){
  const accountGuard=user.method==='password'?' AND EXISTS(SELECT 1 FROM seller_accounts WHERE id=?)':'';
  return [
    env.DB.prepare(`INSERT INTO shop_memberships(shop_id,user_id,role,created_at) SELECT shop_id,?,'owner',? FROM seller_invites WHERE id=? AND email=? AND token_hash=? AND consumed_by IS NULL AND revoked_at IS NULL AND expires_at>?${accountGuard} ON CONFLICT(shop_id,user_id) DO NOTHING`).bind(user.id,now,row.id,user.email,row.token_hash,now,...(accountGuard?[user.id]:[])),
    env.DB.prepare('UPDATE seller_invites SET consumed_at=?,consumed_by=? WHERE id=? AND email=? AND token_hash=? AND consumed_by IS NULL AND revoked_at IS NULL AND expires_at>? AND EXISTS(SELECT 1 FROM shop_memberships WHERE shop_id=seller_invites.shop_id AND user_id=?)').bind(now,user.id,row.id,user.email,row.token_hash,now,user.id),
  ];
}
async function inviteRow(env,token){
  if(!TOKEN.test(token||''))fail(400,'Use a valid shop access link.');
  return first(env,'SELECT i.*,s.slug FROM seller_invites i JOIN shops s ON s.id=i.shop_id WHERE i.token_hash=?',await digest(token));
}
async function availableInvitation(env,row,user,now){
  if(!row||row.revoked_at!==null&&row.revoked_at!==undefined||row.expires_at<=now)return false;
  if(!row.consumed_by)return true;
  if(!user||row.consumed_by!==user.id||row.email!==user.email)return false;
  return Boolean(await first(env,'SELECT shop_id FROM shop_memberships WHERE shop_id=? AND user_id=?',row.shop_id,user.id));
}
async function pendingInvitation(request,env,user,now){
  const token=await cookieInvitationToken(request,env,now);
  return token?availableInvitation(env,await inviteRow(env,token),user,now):false;
}
/** The invitation is the authorization proof; matching an unverified email is not. */
export async function consumeSellerInvite({env,user,token,now}={}){
  configured(env);const time=instant(now),row=await inviteRow(env,token);
  if(row?.consumed_by===user.id&&row.email===user.email){
    const membership=await first(env,'SELECT shop_id FROM shop_memberships WHERE shop_id=? AND user_id=?',row.shop_id,user.id);
    if(membership)return {shopId:row.shop_id,shopSlug:row.slug};
  }
  validInvite(row,user,time);await env.DB.batch(grantStatements(env,row,user,time));
  const saved=await first(env,'SELECT consumed_by FROM seller_invites WHERE id=?',row.id);
  if(saved?.consumed_by!==user.id)fail(409,'This shop access link could not be applied.');
  return {shopId:row.shop_id,shopSlug:row.slug};
}
async function inviteToken(env,row){
  const key=await invitationKey(env);
  return hex(await crypto.subtle.sign('HMAC',key,encoder.encode(`seller-invite:v1:${row.id}:${row.request_id}:${row.input_hash}`)));
}
/** Only the authenticated operator bridge may call this helper. It sends no email. */
export async function createSellerInvite({env={},data,now}={}){
  configured(env);strictObject(data,['shopSlug','email','requestId']);
  if(typeof data.shopSlug!=='string'||!/^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/.test(data.shopSlug))fail(400,'Use a valid shop address.');
  const email=emailAddress(data.email),requestId=data.requestId??crypto.randomUUID();if(!UUID.test(requestId||''))fail(400,'Use a valid access-link request ID.');
  const shop=await first(env,'SELECT id,slug FROM shops WHERE slug=?',data.shopSlug);if(!shop)fail(404,'Shop not found.');
  const time=instant(now),inputHash=await digest(JSON.stringify([shop.id,email]));
  let row=await first(env,'SELECT * FROM seller_invites WHERE request_id=?',requestId);
  if(row&&row.input_hash!==inputHash)fail(409,'This request ID already has different access-link details.');
  if(!row){
    row={id:crypto.randomUUID(),request_id:requestId,input_hash:inputHash,shop_id:shop.id,email,created_at:time,expires_at:time+INVITE_TTL};
    const token=await inviteToken(env,row);
    await env.DB.batch([
      env.DB.prepare('UPDATE seller_invites SET revoked_at=? WHERE shop_id=? AND email=? AND consumed_by IS NULL AND revoked_at IS NULL AND request_id!=?').bind(time,shop.id,email,requestId),
      env.DB.prepare('INSERT INTO seller_invites(id,request_id,input_hash,token_hash,shop_id,email,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(request_id) DO NOTHING').bind(row.id,requestId,inputHash,await digest(token),shop.id,email,time,time+INVITE_TTL),
    ]);
    row=await first(env,'SELECT * FROM seller_invites WHERE request_id=?',requestId);
  }
  if(!row||row.input_hash!==inputHash)fail(409,'This access-link request changed.');
  if(row.revoked_at!==null&&row.revoked_at!==undefined||row.expires_at<=time)fail(410,'This access link has expired. Create a new access-link request.');
  const token=await inviteToken(env,row);if(await digest(token)!==row.token_hash)fail(409,'Create a new access-link request after the operator credential changed.');
  return {invite:{id:row.id,email,shopSlug:shop.slug,expiresAt:new Date(row.expires_at).toISOString()},inviteToken:token,sellerPath:`/seller/${shop.slug}#invite=${token}`};
}

/** Explicit operator repair uses both a private invitation and an exact stored account ID. */
export async function assignSellerInvite({env={},data,now}={}){
  configured(env);strictObject(data,['inviteToken','userId']);
  if(typeof data.userId!=='string'||!data.userId.startsWith('password:')||!UUID.test(data.userId.slice(9)))fail(400,'Use an existing seller account ID.');
  const account=await first(env,'SELECT id,email,display_name FROM seller_accounts WHERE id=?',data.userId);
  if(!account)fail(404,'Seller account not found.');
  const granted=await consumeSellerInvite({env,user:userView(account),token:data.inviteToken,now});
  return {assigned:true,...granted,userId:account.id};
}
/** Cleanup removes this exact member and any invitations that could restore its access. */
export async function revokeSellerMembership({env={},data,now}={}){
  configured(env);strictObject(data,['shopSlug','userId']);
  if(typeof data.shopSlug!=='string'||!/^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/.test(data.shopSlug))fail(400,'Use a valid shop address.');
  if(typeof data.userId!=='string'||!data.userId.startsWith('password:')||!UUID.test(data.userId.slice(9)))fail(400,'Use an existing seller account ID.');
  const account=await first(env,'SELECT id,email FROM seller_accounts WHERE id=?',data.userId),shop=await first(env,'SELECT id FROM shops WHERE slug=?',data.shopSlug);
  if(!account||!shop)fail(404,'Seller account or shop not found.');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM shop_memberships WHERE shop_id=? AND user_id=?').bind(shop.id,account.id),
    env.DB.prepare('UPDATE seller_invites SET revoked_at=? WHERE shop_id=? AND (consumed_by=? OR (consumed_by IS NULL AND email=?)) AND revoked_at IS NULL').bind(instant(now),shop.id,account.id,account.email),
  ]);
  return {revoked:true};
}

const recoveryTTL = 15 * 60 * 1000;
async function recoverPassword(request, env, data, now, issue) {
  const secret = env.SELLER_RECOVERY_SECRET;
  if (typeof secret !== 'string' || !/^[a-zA-Z0-9_-]{48,128}$/.test(secret)) fail(503,'Seller recovery is temporarily unavailable.');
  if (issue && await digest(request.headers.get('authorization') || '') !== await digest('Bearer ' + secret)) fail(403,'Operator access required.');
  strictObject(data, issue ? ['email','shopSlug'] : ['email','shopSlug','expires','token','password']);
  const email = emailAddress(data.email), slug = data.shopSlug;
  if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug)) fail(400,'Invalid shop address.');
  await cleanup(env,now);
  await limitAttempts(request,env,email,issue?'issue-recovery':'redeem-recovery',now);
  const invalid = () => fail(403,'Recovery link invalid or expired. Request a new link.');
  const expires = issue ? now + recoveryTTL : data.expires;
  if (!Number.isSafeInteger(expires) || expires<=now || expires>now+recoveryTTL) invalid();
  const membership = 'SELECT 1 FROM shops s WHERE s.slug=? AND (s.owner_user_id=seller_accounts.id OR EXISTS(SELECT 1 FROM shop_memberships m WHERE m.shop_id=s.id AND m.user_id=seller_accounts.id))';
  const account = await first(env,'SELECT id,password_hash FROM seller_accounts WHERE email=? AND EXISTS('+membership+')',email,slug);
  if (!account) invalid();
  const key = await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const payload = encoder.encode(JSON.stringify(['seller-recovery-v1',new URL(request.url).origin,account.id,slug,email,expires,account.password_hash]));
  if (issue) {
    const token=hex(await crypto.subtle.sign('HMAC',key,payload));
    return json({path:'/account-recovery.html#'+new URLSearchParams({email,shopSlug:slug,expires:String(expires),token}),expires});
  }
  if (typeof data.token!=='string' || !TOKEN.test(data.token) ||
      !await crypto.subtle.verify('HMAC',key,Uint8Array.from(data.token.match(/../g),v=>parseInt(v,16)),payload)) invalid();
  const nextHash=await passwordHash(passwordInput(data.password));
  const result=await env.DB.batch([
    env.DB.prepare('UPDATE seller_accounts SET password_hash=? WHERE id=? AND password_hash=? AND EXISTS('+membership+')').bind(nextHash,account.id,account.password_hash,slug),
    env.DB.prepare('DELETE FROM seller_sessions WHERE user_id=? AND EXISTS(SELECT 1 FROM seller_accounts WHERE id=? AND password_hash=?)').bind(account.id,account.id,nextHash)
  ]);
  if (changes(result[0])!==1) invalid();
  return json({reset:true});
}

async function signup(request,env,data,now){
  strictObject(data,['email','password','inviteToken']);
  const email=emailAddress(data.email),password=passwordInput(data.password);
  await cleanup(env,now);await limitAttempts(request,env,email,'signup',now);
  if(await first(env,'SELECT id FROM seller_accounts WHERE email=?',email))fail(409,'An account may already exist. Try signing in.');
  const user={id:`password:${crypto.randomUUID()}`,email,displayName:email.split('@')[0].slice(0,80),method:'password'};
  let row;const token=await requestedInvitation(request,env,data,now);
  if(token!==undefined){row=await inviteRow(env,token);validInvite(row,user,now);}
  const hash=await passwordHash(password),statements=[];
  const base='INSERT INTO seller_accounts(id,email,display_name,password_hash,created_at) SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM seller_accounts)<10000';
  statements.push(row?env.DB.prepare(`${base} AND EXISTS(SELECT 1 FROM seller_invites WHERE id=? AND email=? AND consumed_by IS NULL AND revoked_at IS NULL AND expires_at>?)`).bind(user.id,email,user.displayName,hash,now,row.id,email,now):env.DB.prepare(base).bind(user.id,email,user.displayName,hash,now));
  if(row)statements.push(...grantStatements(env,row,user,now));
  try{await env.DB.batch(statements);}catch(error){if(/unique constraint|constraint failed/i.test(String(error?.message)))fail(409,'An account may already exist. Try signing in.');throw error;}
  const saved=await first(env,'SELECT id,email,display_name FROM seller_accounts WHERE id=?',user.id);
  if(!saved)fail(row?409:429,row?'This shop access link could not be applied.':'Seller registration is temporarily full.');
  let selectedShopSlug;
  if(row){const consumed=await first(env,'SELECT consumed_by FROM seller_invites WHERE id=?',row.id);if(consumed?.consumed_by!==user.id)fail(409,'This shop access link could not be applied.');selectedShopSlug=row.slug;}
  const cookies=await startSession(request,env,saved,now,hash);if(row)cookies.push(clearInviteCookie());
  return json({user:userView(saved),...(selectedShopSlug?{selectedShopSlug}:{})},201,cookies);
}
async function login(request,env,data,now){
  strictObject(data,['email','password','inviteToken']);const email=emailAddress(data.email),password=passwordInput(data.password);
  await cleanup(env,now);await limitAttempts(request,env,email,'login',now);
  const account=await first(env,'SELECT * FROM seller_accounts WHERE email=?',email);
  if(!await verifyPassword(password,account?.password_hash))fail(401,'Email or password is incorrect.');
  const user=userView(account);let selectedShopSlug;const token=await requestedInvitation(request,env,data,now);
  if(token!==undefined)({shopSlug:selectedShopSlug}=await consumeSellerInvite({env,user,token,now}));
  const cookies=await startSession(request,env,user,now,account.password_hash);if(token!==undefined)cookies.push(clearInviteCookie());
  return json({user,...(selectedShopSlug?{selectedShopSlug}:{})},200,cookies);
}
export async function handleSellerAuthRequest(request,env={},options={}){
  try{
    const path=new URL(request.url).pathname.replace(/^\/api\/platform\/auth\/?/,'').replace(/\/$/,'');
    if(path==='status'&&request.method==='GET'){
      const user=await resolveSellerIdentity(request,env,options);
      return json({user,pendingInvitation:await pendingInvitation(request,env,user,instant(options.now))});
    }
    if(request.method!=='POST')return json({error:'Use POST for seller sign-in actions.'},405);
    requestOrigin(request);configured(env);const data=await body(request),now=instant(options.now);
    if(path==='recovery-link'||path==='recover')return await recoverPassword(request,env,data,now,path==='recovery-link');
    if(path==='signup')return await signup(request,env,data,now);
    if(path==='login')return await login(request,env,data,now);
    if(path==='invitation'){
      strictObject(data,['inviteToken']);const row=await inviteRow(env,data.inviteToken),user=await resolveSellerIdentity(request,env,options);
      if(!await availableInvitation(env,row,user,now))fail(403,'This shop access link is invalid or has expired.');
      return json({pendingInvitation:true},200,[await pendingInviteCookie(env,data.inviteToken,Math.min(now+PENDING_INVITE_TTL,row.expires_at),now)]);
    }
    if(path==='invitation/accept'){
      strictObject(data,['inviteToken']);const user=await resolveSellerIdentity(request,env,options);
      if(!user)fail(401,'Sign in to accept this shop invitation.');
      const token=await requestedInvitation(request,env,data,now);
      if(token===undefined)fail(400,'Open your private shop access link again.');
      const granted=await consumeSellerInvite({env,user,token,now});
      return json({selectedShopSlug:granted.shopSlug},200,[clearInviteCookie()]);
    }
    if(path==='logout'){
      strictObject(data,[]);const session=cookie(request,SESSION_COOKIE);
      if(TOKEN.test(session.value||''))await env.DB.prepare('DELETE FROM seller_sessions WHERE token_hash=?').bind(await digest(session.value)).run();
      return json({user:null},200,[setCookie(SESSION_COOKIE,'',0),modeCookie(),clearInviteCookie()]);
    }
    fail(404,'Seller sign-in action not found.');
  }catch(error){return json({error:error instanceof CatalogError?error.message:'Seller sign-in is temporarily unavailable. Please try again.'},error instanceof CatalogError?error.status:503);}
}
