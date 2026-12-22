import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile,readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { handleSellerAuthRequest,resolveSellerIdentity,createSellerInvite,consumeSellerInvite } from '../platform/backend/seller-auth.mjs';
import { handleInstagramImportRequest } from '../platform/backend/instagram-jobs.mjs';

const migrationRoot=new URL('../platform/hosted/drizzle/',import.meta.url);
const migrations=(await Promise.all((await readdir(migrationRoot)).filter(name=>name.endsWith('.sql')).sort().map(name=>readFile(new URL(name,migrationRoot),'utf8')))).join('\n');
const origin='https://catalog.example',secret='x'.repeat(64);
const password='a short password';
async function fixture(t){
  const db=new DatabaseSync(':memory:');db.exec(migrations);t.after(()=>db.close());
  let time=Date.parse('2026-11-20T10:00:00Z');
  const DB={prepare(sql){let args=[];const statement={bind(...values){args=values;return statement;},async first(){return db.prepare(sql).get(...args)||null;},async all(){return{results:db.prepare(sql).all(...args)};},async run(){return statement.runSync();},runSync(){return{meta:{changes:db.prepare(sql).run(...args).changes}};}};return statement;},async batch(statements){db.exec('BEGIN IMMEDIATE');try{const result=statements.map(value=>value.runSync());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}};
  const env={DB,TRYON_BRIDGE_SECRET:secret},options={now:()=>time};
  const request=(action,{method=action==='status'?'GET':'POST',data={},cookie='',headers={},requestOrigin=origin}={})=>{
    const all={...headers};if(method!=='GET'){all['content-type']='application/json';if(requestOrigin!==null)all.origin=requestOrigin;}if(cookie)all.cookie=cookie;
    return new Request(`${origin}/api/platform/auth/${action}`,{method,headers:all,...method==='GET'?{}:{body:JSON.stringify(data)}});
  };
  const call=(action,parameters)=>handleSellerAuthRequest(request(action,parameters),env,options);
  const bridge=(action,data,authorized=true)=>handleInstagramImportRequest(new Request(`${origin}/api/platform/instagram-imports/bridge/seller-invite/${action}`,{method:'POST',headers:{'content-type':'application/json',...(authorized?{authorization:`Bearer ${secret}`}:{})},body:JSON.stringify(data)}),env,options);
  const identity=(cookie='',headers={})=>resolveSellerIdentity(request('status',{cookie,headers}),env,options);
  const cookies=response=>response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  const shop=(slug='sample-shop',owner=`pending-bootstrap:${randomUUID()}`)=>{const id=randomUUID();db.prepare('INSERT INTO shops(id,owner_user_id,slug,name,instagram_handle,whatsapp_number,description,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id,owner,slug,'Sample shop','sample','','',new Date(time).toISOString(),new Date(time).toISOString());return{id,slug,owner};};
  const invite=(shopSlug,email='seller@example.com',requestId=randomUUID())=>createSellerInvite({env,data:{shopSlug,email,requestId},now:()=>time});
  const signup=(email='seller@example.com',extra={})=>call('signup',{data:{email,password,...extra}});
  return{db,env,options,request,call,bridge,identity,cookies,shop,invite,signup,now:()=>time,setTime:value=>time=value};
}

test('email signup hashes passwords and creates an opaque secure session without claiming a shop',async t=>{
  const f=await fixture(t),response=await f.signup('  Seller@Example.com  ');assert.equal(response.status,201,await response.clone().text());const data=await response.json(),cookies=f.cookies(response);
  assert.equal(data.user.email,'seller@example.com');assert.match(data.user.id,/^password:/);assert.equal(data.user.method,'password');
  assert.equal(Object.hasOwn(data,'token'),false);assert.equal(Object.hasOwn(data.user,'passwordHash'),false);
  for(const cookie of response.headers.getSetCookie()){assert.match(cookie,/HttpOnly/);assert.match(cookie,/Secure/);assert.match(cookie,/SameSite=Lax/);assert.match(cookie,/Path=\//);assert.doesNotMatch(cookie,/Domain=/);}
  const account=f.db.prepare('SELECT * FROM seller_accounts').get();assert.notEqual(account.password_hash,password);assert.match(account.password_hash,/^pbkdf2-sha256:100000:/);
  const session=f.db.prepare('SELECT * FROM seller_sessions').get();assert.equal(cookies.includes(session.token_hash),false);assert.equal(session.user_id,data.user.id);
  assert.deepEqual(await f.identity(cookies),data.user);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM shop_memberships').get().count,0);
});
test('password validation is simple, unknown and wrong passwords share a generic failure, and login rotates sessions',async t=>{
  const f=await fixture(t);assert.equal((await f.signup('seller@example.com',{password:'short'})).status,400);
  const first=await f.signup(),oldCookie=f.cookies(first),oldSession=f.db.prepare('SELECT token_hash FROM seller_sessions').get().token_hash;
  const wrong=await f.call('login',{data:{email:'seller@example.com',password:'wrong password'}}),unknown=await f.call('login',{data:{email:'unknown@example.com',password:'wrong password'}});
  assert.equal(wrong.status,401);assert.deepEqual(await wrong.json(),await unknown.json());
  const logged=await f.call('login',{cookie:oldCookie,data:{email:'SELLER@example.com',password}});assert.equal(logged.status,200);
  assert.notEqual(f.cookies(logged),oldCookie);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM seller_sessions WHERE token_hash=?').get(oldSession).count,0);
  assert.equal(await f.identity(oldCookie),null);assert.equal((await f.identity(f.cookies(logged))).email,'seller@example.com');
});
test('logout and expired local sessions do not silently switch to a Sites account',async t=>{
  const f=await fixture(t),legacy={'oai-authenticated-user-id':'legacy-site-user','oai-authenticated-user-email':'legacy@example.com'};
  assert.equal((await f.identity('',legacy)).method,'sites');
  const response=await f.signup(),cookie=f.cookies(response);assert.equal((await f.identity(cookie,legacy)).method,'password');
  assert.equal(await f.identity('__Host-rdai_session=invalid',legacy),null);
  f.setTime(f.now()+7*86400000+1);assert.equal(await f.identity(cookie,legacy),null);assert.equal(await f.identity('__Host-rdai_auth_mode=local',legacy),null);
  const logout=await f.call('logout',{cookie});assert.equal(logout.status,200);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM seller_sessions').get().count,0);
  assert.equal(await f.identity(f.cookies(logout),legacy),null);
});
test('auth writes require same-origin JSON and bound request size before changing accounts',async t=>{
  const f=await fixture(t);
  for(const requestOrigin of [null,'https://evil.example','null'])assert.equal((await f.call('signup',{requestOrigin,data:{email:'seller@example.com',password}})).status,403);
  assert.equal((await f.call('signup',{headers:{'sec-fetch-site':'cross-site'},data:{email:'seller@example.com',password}})).status,403);
  assert.equal((await f.call('signup',{data:{email:'seller@example.com',password,role:'admin'}})).status,400);
  const oversized=new Request(`${origin}/api/platform/auth/signup`,{method:'POST',headers:{origin,'content-type':'application/json'},body:'x'.repeat(4097)});assert.equal((await handleSellerAuthRequest(oversized,f.env,f.options)).status,413);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM seller_accounts').get().count,0);
});
test('rate limits atomically bound attempts and persist no raw source IP or attempted email',async t=>{
  const f=await fixture(t);for(let index=0;index<12;index++){const response=await f.call('login',{data:{email:'unknown@example.com',password},headers:{'cf-connecting-ip':'192.0.2.15'}});assert.equal(response.status,401);}
  assert.equal((await f.call('login',{data:{email:'unknown@example.com',password},headers:{'cf-connecting-ip':'192.0.2.16'}})).status,429);
  const rates=f.db.prepare('SELECT * FROM seller_auth_rate_limits').all();assert.ok(rates.length);assert.doesNotMatch(JSON.stringify(rates),/unknown@example\.com|192\.0\.2/);
  f.setTime(f.now()+900001);assert.equal((await f.call('login',{data:{email:'unknown@example.com',password}})).status,401);
});
test('operator invitations are hashed, request-idempotent, email-bound, and grant membership without changing existing ownership',async t=>{
  const f=await fixture(t),shop=f.shop(),requestId=randomUUID(),invite=await f.invite(shop.slug,'seller@example.com',requestId);
  assert.equal(invite.sellerPath,`/seller/${shop.slug}#invite=${invite.inviteToken}`);
  assert.deepEqual(await f.invite(shop.slug,'seller@example.com',requestId),invite);
  assert.equal(JSON.stringify(f.db.prepare('SELECT * FROM seller_invites').get()).includes(invite.inviteToken),false);
  await assert.rejects(f.invite(shop.slug,'another@example.com',requestId),error=>error.status===409);
  const wrong=await f.signup('wrong@example.com',{inviteToken:invite.inviteToken});assert.equal(wrong.status,403);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM seller_accounts').get().count,0);
  const signed=await f.signup('seller@example.com',{inviteToken:invite.inviteToken});assert.equal(signed.status,201,await signed.clone().text());const data=await signed.json();assert.equal(data.selectedShopSlug,shop.slug);
  assert.equal(f.db.prepare('SELECT owner_user_id FROM shops WHERE id=?').get(shop.id).owner_user_id,shop.owner);
  assert.equal(f.db.prepare('SELECT user_id FROM shop_memberships WHERE shop_id=?').get(shop.id).user_id,data.user.id);
  const consumed=f.db.prepare('SELECT consumed_by FROM seller_invites').get();assert.equal(consumed.consumed_by,data.user.id);
  const login=await f.call('login',{data:{email:'seller@example.com',password,inviteToken:invite.inviteToken}});assert.equal(login.status,200);assert.equal((await login.json()).selectedShopSlug,shop.slug);
});
test('matching an existing account email alone never claims a prepared seller bootstrap',async t=>{
  const f=await fixture(t),shop=f.shop(),email='seller@example.com',emailHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(email))),byte=>byte.toString(16).padStart(2,'0')).join('');
  f.db.prepare('INSERT INTO seller_bootstraps(shop_id,owner_email_hash,placeholder_owner_id,config_hash,created_at) VALUES(?,?,?,?,?)').run(shop.id,emailHash,shop.owner,'test',new Date(f.now()).toISOString());
  const response=await f.signup(email);assert.equal(response.status,201);
  assert.equal(f.db.prepare('SELECT claimed_user_id FROM seller_bootstraps').get().claimed_user_id,null);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM shop_memberships').get().count,0);
});
test('invitation reissue revokes old unconsumed links and expiry never creates an account or membership',async t=>{
  const f=await fixture(t),shop=f.shop(),old=await f.invite(shop.slug),fresh=await f.invite(shop.slug);
  assert.notEqual(old.inviteToken,fresh.inviteToken);assert.equal((await f.signup('seller@example.com',{inviteToken:old.inviteToken})).status,403);
  f.setTime(f.now()+7*86400000+1);assert.equal((await f.signup('seller@example.com',{inviteToken:fresh.inviteToken})).status,403);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM seller_accounts').get().count,0);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM shop_memberships').get().count,0);
});
test('the same password account can receive access to another shop without replacing its first membership',async t=>{
  const f=await fixture(t),one=f.shop('first-shop'),two=f.shop('second-shop'),first=await f.invite(one.slug),response=await f.signup('seller@example.com',{inviteToken:first.inviteToken}),user=(await response.json()).user;
  const second=await f.invite(two.slug);assert.deepEqual(await consumeSellerInvite({env:f.env,user,token:second.inviteToken,now:f.now}),{shopId:two.id,shopSlug:two.slug});
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM shop_memberships WHERE user_id=?').get(user.id).count,2);
  const alien={...user,id:`password:${randomUUID()}`};await assert.rejects(consumeSellerInvite({env:f.env,user:alien,token:second.inviteToken,now:f.now}),error=>error.status===403);
});
test('racing first signups cannot redeem one invitation for two accounts',async t=>{
  const f=await fixture(t),shop=f.shop(),invite=await f.invite(shop.slug);
  const responses=await Promise.all([f.signup('seller@example.com',{inviteToken:invite.inviteToken}),f.signup('seller@example.com',{inviteToken:invite.inviteToken})]);
  assert.deepEqual(responses.map(response=>response.status).sort(),[201,409]);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM seller_accounts').get().count,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM shop_memberships').get().count,1);
  const member=f.db.prepare('SELECT user_id FROM shop_memberships').get();
  assert.equal(f.db.prepare('SELECT consumed_by FROM seller_invites').get().consumed_by,member.user_id);
});
test('separate browser logins retain at most ten sessions for one account',async t=>{
  const f=await fixture(t);await f.signup();
  for(let count=0;count<11;count++){const response=await f.call('login',{data:{email:'seller@example.com',password}});assert.equal(response.status,200);}
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM seller_sessions').get().count,10);
});

test('an invitation survives page refresh in a bounded HttpOnly cookie and signup redeems it without a body token',async t=>{
  const f=await fixture(t),shop=f.shop(),invite=await f.invite(shop.slug);
  const exchange=await f.call('invitation',{data:{inviteToken:invite.inviteToken}});assert.equal(exchange.status,200,await exchange.clone().text());
  assert.deepEqual(await exchange.json(),{pendingInvitation:true});
  const header=exchange.headers.getSetCookie()[0],pending=f.cookies(exchange);
  assert.match(header,/^__Host-rdai_invite=/);assert.match(header,/Max-Age=1800/);assert.match(header,/HttpOnly; Secure; SameSite=Lax/);assert.doesNotMatch(header,/Domain=/);
  const status=await f.call('status',{cookie:pending});assert.deepEqual(await status.json(),{user:null,pendingInvitation:true});
  const signed=await f.call('signup',{cookie:pending,data:{email:'seller@example.com',password}});assert.equal(signed.status,201,await signed.clone().text());
  const user=await signed.json();assert.equal(user.selectedShopSlug,shop.slug);
  assert.equal(f.db.prepare('SELECT user_id FROM shop_memberships WHERE shop_id=?').get(shop.id).user_id,user.user.id);
  assert.ok(signed.headers.getSetCookie().some(cookie=>/^__Host-rdai_invite=;.*Max-Age=0/.test(cookie)));
  assert.deepEqual(await(await f.call('status',{cookie:f.cookies(signed)})).json(),{user:user.user,pendingInvitation:false});
});

test('wrong passwords preserve the pending invitation and an existing account can redeem it on retry',async t=>{
  const f=await fixture(t),shop=f.shop(),existing=await f.signup(),account=await existing.json(),invite=await f.invite(shop.slug);
  const exchange=await f.call('invitation',{data:{inviteToken:invite.inviteToken}}),pending=f.cookies(exchange);
  const wrong=await f.call('login',{cookie:pending,data:{email:'seller@example.com',password:'incorrect password'}});
  assert.equal(wrong.status,401);assert.equal(wrong.headers.getSetCookie().length,0);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM shop_memberships').get().n,0);
  assert.equal((await(await f.call('status',{cookie:pending})).json()).pendingInvitation,true);
  const retry=await f.call('login',{cookie:pending,data:{email:'seller@example.com',password}});assert.equal(retry.status,200);assert.equal((await retry.json()).selectedShopSlug,shop.slug);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM seller_accounts').get().n,1);assert.equal(f.db.prepare('SELECT user_id FROM shop_memberships').get().user_id,account.user.id);
});

test('a signed-in intended account accepts a pending invitation, while a different email cannot consume it',async t=>{
  const f=await fixture(t),shop=f.shop(),owner=await f.signup(),ownerCookie=f.cookies(owner),ownerUser=(await owner.json()).user;
  const wrong=await f.signup('different@example.com'),wrongCookie=f.cookies(wrong),invite=await f.invite(shop.slug);
  const exchange=await f.call('invitation',{cookie:wrongCookie,data:{inviteToken:invite.inviteToken}}),pending=f.cookies(exchange);
  const denied=await f.call('invitation/accept',{cookie:wrongCookie+'; '+pending,data:{}});assert.equal(denied.status,403);assert.equal(denied.headers.getSetCookie().length,0);
  assert.equal((await(await f.call('status',{cookie:wrongCookie+'; '+pending})).json()).pendingInvitation,true);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM shop_memberships').get().n,0);
  assert.equal((await f.call('invitation/accept',{cookie:pending,data:{}})).status,401);
  const accepted=await f.call('invitation/accept',{cookie:ownerCookie+'; '+pending,data:{}});assert.equal(accepted.status,200);assert.deepEqual(await accepted.json(),{selectedShopSlug:shop.slug});
  assert.match(accepted.headers.getSetCookie()[0],/^__Host-rdai_invite=;.*Max-Age=0/);
  assert.equal(f.db.prepare('SELECT user_id FROM shop_memberships').get().user_id,ownerUser.id);
  const repeated=await f.call('invitation',{cookie:ownerCookie,data:{inviteToken:invite.inviteToken}});assert.equal(repeated.status,200);
  assert.equal((await(await f.call('status',{cookie:ownerCookie+'; '+f.cookies(repeated)})).json()).pendingInvitation,true);
  assert.equal((await f.call('invitation',{cookie:wrongCookie,data:{inviteToken:invite.inviteToken}})).status,403);
  assert.equal((await f.call('invitation/accept',{cookie:ownerCookie,data:{inviteToken:invite.inviteToken}})).status,200);
});

test('pending invitation cookie expiry, tampering, revocation and cross-origin writes never grant membership',async t=>{
  const f=await fixture(t),shop=f.shop(),invite=await f.invite(shop.slug),exchange=await f.call('invitation',{data:{inviteToken:invite.inviteToken}}),pending=f.cookies(exchange);
  assert.equal((await f.call('invitation',{requestOrigin:'https://evil.example',data:{inviteToken:invite.inviteToken}})).status,403);
  assert.equal((await f.call('invitation/accept',{requestOrigin:'https://evil.example',cookie:pending,data:{}})).status,403);
  assert.equal((await f.call('invitation',{data:{inviteToken:invite.inviteToken,shopSlug:shop.slug}})).status,400);
  const tampered=pending.slice(0,-1)+(pending.endsWith('0')?'1':'0');assert.equal((await(await f.call('status',{cookie:tampered})).json()).pendingInvitation,false);
  f.setTime(f.now()+30*60000+1);assert.equal((await(await f.call('status',{cookie:pending})).json()).pendingInvitation,false);
  const fresh=await f.call('invitation',{data:{inviteToken:invite.inviteToken}}),freshCookie=f.cookies(fresh);await f.invite(shop.slug);
  assert.equal((await(await f.call('status',{cookie:freshCookie})).json()).pendingInvitation,false);
  assert.equal((await f.call('signup',{cookie:freshCookie,data:{email:'seller@example.com',password}})).status,403);
  const logout=await f.call('logout',{cookie:freshCookie,data:{}});assert.ok(logout.headers.getSetCookie().some(cookie=>/^__Host-rdai_invite=;.*Max-Age=0/.test(cookie)));
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM seller_accounts').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM shop_memberships').get().n,0);
});

test('private operator assignment resolves the exact account and remains authorized, email-bound and idempotent',async t=>{
  const f=await fixture(t),shop=f.shop(),registered=await f.signup(),user=(await registered.json()).user,invite=await f.invite(shop.slug),data={inviteToken:invite.inviteToken,userId:user.id};
  const stored=f.db.prepare('SELECT password_hash FROM seller_accounts WHERE id=?').get(user.id).password_hash;
  assert.equal((await f.bridge('assign',data,false)).status,401);
  assert.equal((await f.bridge('assign',{...data,userId:`password:${randomUUID()}`})).status,404);
  assert.equal((await f.bridge('assign',{...data,email:user.email})).status,400);
  const wrong=await f.signup('other@example.com'),wrongUser=(await wrong.json()).user;
  assert.equal((await f.bridge('assign',{...data,userId:wrongUser.id})).status,403);
  const result=await f.bridge('assign',data);assert.equal(result.status,200,await result.clone().text());assert.deepEqual(await result.json(),{assigned:true,shopId:shop.id,shopSlug:shop.slug,userId:user.id});assert.equal(result.headers.getSetCookie().length,0);
  assert.equal((await f.bridge('assign',data)).status,200);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM shop_memberships').get().n,1);
  assert.equal(f.db.prepare('SELECT password_hash FROM seller_accounts WHERE id=?').get(user.id).password_hash,stored);assert.equal(f.db.prepare('SELECT owner_user_id FROM shops WHERE id=?').get(shop.id).owner_user_id,shop.owner);
});

test('private operator revocation is scoped to one member and shop and never rewrites ownership',async t=>{
  const f=await fixture(t),one=f.shop('first-shop'),two=f.shop('second-shop'),registered=await f.signup(),user=(await registered.json()).user;
  const stranger=await f.signup('other@example.com'),other=(await stranger.json()).user;
  const first=await f.invite(one.slug),second=await f.invite(two.slug),others=await f.invite(one.slug,other.email);
  for(const [invite,userId]of [[first,user.id],[second,user.id],[others,other.id]])assert.equal((await f.bridge('assign',{inviteToken:invite.inviteToken,userId})).status,200);
  const pending=await f.invite(one.slug);
  const data={shopSlug:one.slug,userId:user.id};assert.equal((await f.bridge('revoke',data,false)).status,401);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM shop_memberships').get().n,3);
  const revoked=await f.bridge('revoke',data);assert.equal(revoked.status,200);assert.deepEqual(await revoked.json(),{revoked:true});assert.equal((await f.bridge('revoke',data)).status,200);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM shop_memberships WHERE shop_id=? AND user_id=?').get(one.id,user.id).n,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM shop_memberships WHERE shop_id=? AND user_id=?').get(two.id,user.id).n,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM shop_memberships WHERE shop_id=? AND user_id=?').get(one.id,other.id).n,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM seller_invites WHERE revoked_at IS NOT NULL').get().n,2);
  assert.equal((await f.bridge('assign',{inviteToken:pending.inviteToken,userId:user.id})).status,403);
  assert.equal((await f.bridge('assign',{inviteToken:first.inviteToken,userId:user.id})).status,403);assert.equal((await f.bridge('assign',{inviteToken:second.inviteToken,userId:user.id})).status,200);
  assert.equal(f.db.prepare('SELECT owner_user_id FROM shops WHERE id=?').get(one.id).owner_user_id,one.owner);
});

test('owner recovery is scoped, expires, rotates the password and invalidates sessions and outstanding links',async t=>{
  const f=await fixture(t);
  const signup=await f.signup(), user=(await signup.clone().json()).user;
  const cookie=f.cookies(signup), shop=f.shop('recovery-shop',user.id);
  const data={email:user.email,shopSlug:shop.slug};
  f.env.SELLER_RECOVERY_SECRET='K'.repeat(64);
  const headers={authorization:'Bearer '+f.env.SELLER_RECOVERY_SECRET};
  assert.equal((await f.call('recovery-link',{data})).status,403);
  assert.equal((await f.call('recovery-link',{data:{...data,shopSlug:'other-shop'},headers})).status,403);
  const issue=await f.call('recovery-link',{data,headers});assert.equal(issue.status,200);
  const params=Object.fromEntries(new URL((await issue.json()).path,origin).hash.slice(1).split('&').map(s=>s.split('=').map(decodeURIComponent)));
  const redeem={...params,expires:Number(params.expires),password:'replacement-password'};
  f.setTime(redeem.expires);assert.equal((await f.call('recover',{data:redeem})).status,403);
  f.setTime(redeem.expires-1000);
  assert.equal((await f.call('recover',{data:redeem})).status,200);
  assert.equal((await f.call('recover',{data:redeem})).status,403);
  assert.equal(await f.identity(cookie),null);
  assert.equal((await f.call('login',{data:{email:user.email,password}})).status,401);
  assert.equal((await f.call('login',{data:{email:user.email,password:redeem.password}})).status,200);
});
