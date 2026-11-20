import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile,readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { handleSellerAuthRequest,resolveSellerIdentity,createSellerInvite,consumeSellerInvite } from '../platform/backend/seller-auth.mjs';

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
  const identity=(cookie='',headers={})=>resolveSellerIdentity(request('status',{cookie,headers}),env,options);
  const cookies=response=>response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  const shop=(slug='sample-shop',owner=`pending-bootstrap:${randomUUID()}`)=>{const id=randomUUID();db.prepare('INSERT INTO shops(id,owner_user_id,slug,name,instagram_handle,whatsapp_number,description,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id,owner,slug,'Sample shop','sample','','',new Date(time).toISOString(),new Date(time).toISOString());return{id,slug,owner};};
  const invite=(shopSlug,email='seller@example.com',requestId=randomUUID())=>createSellerInvite({env,data:{shopSlug,email,requestId},now:()=>time});
  const signup=(email='seller@example.com',extra={})=>call('signup',{data:{email,password,...extra}});
  return{db,env,options,request,call,identity,cookies,shop,invite,signup,now:()=>time,setTime:value=>time=value};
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
