import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,origin,password,mergeCookies} from './helpers.mjs';
import {resolveUser,requireMembership,createShop,createInvitation,DEFAULT_THEME} from '../server/auth.mjs';

test('signup atomically creates the account, shop, membership, theme and secure session',async t=>{
 const f=await fixture(t),r=await f.signup('  Seller@Example.test  ',{shopName:'My boutique',slug:'my-boutique'});assert.equal(r.status,201,await r.clone().text());const data=await r.json();
 assert.equal(data.user.email,'seller@example.test');assert.equal(data.shops.length,1);assert.equal(data.shop.slug,'my-boutique');assert.equal(data.shop.name,'My boutique');assert.equal(data.shop.draftVersion,1);assert.equal(data.shop.publishedRevisionId,null);
 for(const name of ['accounts','shops','memberships','themes','sessions'])assert.equal(f.db.prepare(`SELECT COUNT(*) n FROM v2_${name}`).get().n,1,name);
 const member=f.db.prepare('SELECT * FROM v2_memberships').get();assert.equal(member.account_id,data.user.id);assert.equal(member.shop_id,data.shop.id);assert.equal(member.role,'owner');
 assert.deepEqual(JSON.parse(f.db.prepare('SELECT config_json FROM v2_themes').get().config_json),DEFAULT_THEME);
 assert.notEqual(f.db.prepare('SELECT password_hash FROM v2_accounts').get().password_hash,password);assert.match(f.db.prepare('SELECT password_hash FROM v2_accounts').get().password_hash,/^pbkdf2-sha256:100000:/);
 const header=r.headers.getSetCookie()[0];assert.match(header,/^__Host-rdai_v2_session=/);assert.match(header,/Secure/);assert.match(header,/HttpOnly/);assert.match(header,/SameSite=Lax/);assert.doesNotMatch(header,/Domain=/);
 assert.equal(f.cookies(r).includes(f.db.prepare('SELECT token_hash FROM v2_sessions').get().token_hash),false);
 assert.deepEqual(await resolveUser(f.request('session',{cookie:f.cookies(r)}),f.env,f.options),data.user);
 const status=await f.call('session',{cookie:f.cookies(r)});assert.deepEqual((await status.json()).shop,data.shop);assert.equal(Object.hasOwn(data.user,'password_hash'),false);
});
test('a conflicting shop address rolls back registration without a no-shop or orphan account',async t=>{
 const f=await fixture(t);assert.equal((await f.signup('first@example.test',{slug:'existing-address'})).status,201);
 const failed=await f.signup('second@example.test',{slug:'existing-address'});assert.equal(failed.status,409);assert.equal(failed.headers.getSetCookie().length,0);
 for(const name of ['accounts','shops','memberships','themes','sessions'])assert.equal(f.db.prepare(`SELECT COUNT(*) n FROM v2_${name}`).get().n,1,name);
 assert.equal(f.db.prepare('SELECT id FROM v2_accounts WHERE email=?').get('second@example.test'),undefined);
});
test('legacy cookies and Sites identity never become v2 identity or shop authority',async t=>{
 const f=await fixture(t),r=await f.signup();const data=await r.json();
 const headers={'oai-authenticated-user-id':data.user.id,'oai-authenticated-user-email':data.user.email};
 const cookie='__Host-rdai_session='+'a'.repeat(64)+'; __Host-rdai_auth_mode=local';
 assert.equal(await resolveUser(f.request('session',{headers,cookie}),f.env,f.options),null);
 assert.deepEqual(await(await f.call('session',{headers,cookie})).json(),{user:null,shops:[],shop:null,pendingInvitation:false});
 assert.equal(await resolveUser(f.request('session',{cookie:f.cookies(r)+'; '+f.cookies(r)}),f.env,f.options),null);
});
test('login validates simple passwords, uses generic failures and rotates the browser session',async t=>{
 const f=await fixture(t);assert.equal((await f.signup('seller@example.test',{password:'short'})).status,400);
 const registered=await f.signup(),old=f.cookies(registered),data=await registered.json();
 const wrong=await f.call('auth/login',{method:'POST',data:{email:'seller@example.test',password:'wrong password'}}),unknown=await f.call('auth/login',{method:'POST',data:{email:'unknown@example.test',password:'wrong password'}});
 assert.equal(wrong.status,401);assert.deepEqual(await wrong.json(),await unknown.json());
 const response=await f.call('auth/login',{method:'POST',cookie:old,data:{email:'SELLER@example.test',password}});assert.equal(response.status,200);assert.notEqual(f.cookies(response),old);assert.equal(await resolveUser(f.request('session',{cookie:old}),f.env,f.options),null);
 assert.equal((await response.json()).shop.id,data.shop.id);
 const current=f.cookies(response);assert.ok(await resolveUser(f.request('session',{cookie:current}),f.env,f.options));
 f.setTime(f.now()+7*86400000+1);assert.equal(await resolveUser(f.request('session',{cookie:current}),f.env,f.options),null);
});
test('logout revokes the server session and does not fall back after reload',async t=>{
 const f=await fixture(t),registered=await f.signup(),cookie=f.cookies(registered);
 const out=await f.call('auth/logout',{method:'POST',cookie,data:{}});assert.equal(out.status,200);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_sessions').get().n,0);assert.ok(out.headers.getSetCookie().some(cookie=>cookie.startsWith('__Host-rdai_v2_session=;')));
 assert.equal((await(await f.call('session',{cookie,headers:{'oai-authenticated-user-id':'legacy'}})).json()).user,null);
});
test('account mutations enforce same-origin JSON and bounded fields and bytes',async t=>{
 const f=await fixture(t);for(const requestOrigin of [null,'https://other.example','null'])assert.equal((await f.call('auth/signup',{method:'POST',requestOrigin,data:{email:'seller@example.test',password}})).status,403);
 assert.equal((await f.call('auth/signup',{method:'POST',data:{email:'seller@example.test',password,role:'owner'}})).status,400);
 assert.equal((await f.call('auth/signup',{method:'POST',headers:{'sec-fetch-site':'cross-site'},data:{email:'seller@example.test',password}})).status,403);
 assert.equal((await f.call('auth/signup',{method:'POST',body:'{}'})).status,415);
 const large=await f.call('auth/signup',{method:'POST',headers:{'content-type':'application/json'},body:'x'.repeat(4097)});assert.equal(large.status,413);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_accounts').get().n,0);
});
test('member scopes isolate shops and revoking membership immediately removes access',async t=>{
 const f=await fixture(t),one=await(await f.signup('one@example.test')).json(),two=await(await f.signup('two@example.test')).json();
 assert.equal((await requireMembership(f.env,one.user.id,one.shop.id)).id,one.shop.id);await assert.rejects(requireMembership(f.env,one.user.id,two.shop.id),e=>e.status===404);await assert.rejects(requireMembership(f.env,one.user.id,'not-an-id'),e=>e.status===404);
 const second=await createShop(f.env,one.user.id,{name:'A second shop',slug:'second-shop'},f.options);assert.equal((await requireMembership(f.env,one.user.id,second.id)).membership_role,'owner');
 f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(one.shop.id,one.user.id);await assert.rejects(requireMembership(f.env,one.user.id,one.shop.id),e=>e.status===404);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_accounts').get().n,2);
});
test('attempt limits are durable and do not store raw attempted email or IP',async t=>{
 const f=await fixture(t);for(let i=0;i<15;i++)assert.equal((await f.call('auth/login',{method:'POST',headers:{'cf-connecting-ip':'192.0.2.5'},data:{email:'unknown@example.test',password}})).status,401);
 assert.equal((await f.call('auth/login',{method:'POST',data:{email:'unknown@example.test',password}})).status,429);assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM v2_auth_limits').all()),/192\.0\.2\.5|unknown@example/);
 f.setTime(f.now()+900001);assert.equal((await f.call('auth/login',{method:'POST',data:{email:'unknown@example.test',password}})).status,401);
});
test('independent logins retain at most ten active sessions for an account',async t=>{
 const f=await fixture(t);await f.signup();for(let i=0;i<11;i++)assert.equal((await f.call('auth/login',{method:'POST',data:{email:'seller@example.test',password}})).status,200);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_sessions').get().n,10);
});
test('invitation signup survives refresh and binds the account to the prepared shop atomically',async t=>{
 const f=await fixture(t),prepared=await(await f.signup('operator@example.test')).json();
 const invitation=await createInvitation(f.env,{shopId:prepared.shop.id,email:'seller@example.test'},f.options);
 const exchanged=await f.call('auth/invitation',{method:'POST',data:{token:invitation.token}});assert.equal(exchanged.status,200);const pending=f.cookies(exchanged);assert.match(exchanged.headers.getSetCookie()[0],/Max-Age=1800/);assert.equal((await(await f.call('session',{cookie:pending})).json()).pendingInvitation,true);
 const wrong=await f.signup('different@example.test',{invitationToken:invitation.token});assert.equal(wrong.status,403);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_accounts').get().n,1);
 const response=await f.call('auth/signup',{method:'POST',cookie:pending,data:{email:'seller@example.test',password}});assert.equal(response.status,201,await response.clone().text());const signed=await response.json();assert.equal(signed.shop.id,prepared.shop.id);assert.equal(signed.shops.length,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_shops').get().n,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_memberships').get().n,2);
 assert.equal((await(await f.call('session',{cookie:f.cookies(response)})).json()).pendingInvitation,false);assert.equal(f.db.prepare('SELECT consumed_by FROM v2_invitations').get().consumed_by,signed.user.id);assert.equal(f.db.prepare('SELECT token_hash FROM v2_invitations').get().token_hash.includes(invitation.token),false);
});
test('an existing seller accepts the exact invitation after wrong-password retry without losing either shop',async t=>{
 const f=await fixture(t),target=await(await f.signup('operator@example.test')).json(),registered=await f.signup(),seller=await registered.json();
 const invitation=await createInvitation(f.env,{shopId:target.shop.id,email:seller.user.email},f.options),exchanged=await f.call('auth/invitation',{method:'POST',data:{token:invitation.token}}),pending=f.cookies(exchanged);
 const failed=await f.call('auth/login',{method:'POST',cookie:pending,data:{email:seller.user.email,password:'incorrect password'}});assert.equal(failed.status,401);assert.equal(failed.headers.getSetCookie().length,0);assert.equal((await(await f.call('session',{cookie:pending})).json()).pendingInvitation,true);
 const response=await f.call('auth/login',{method:'POST',cookie:pending,data:{email:seller.user.email,password}});assert.equal(response.status,200);const data=await response.json();assert.equal(data.shop.id,target.shop.id);assert.equal(data.acceptedShopId,target.shop.id);assert.equal(data.shops.length,2);assert.ok(data.shops.some(shop=>shop.id===seller.shop.id));
});
test('invitations are request-idempotent, bounded, tamper-resistant and cannot grant a different account',async t=>{
 const f=await fixture(t),target=await(await f.signup('operator@example.test')).json(),sellerResponse=await f.signup(),seller=await sellerResponse.json(),otherResponse=await f.signup('other@example.test'),requestId=randomUUID();
 const invitation=await createInvitation(f.env,{shopId:target.shop.id,email:seller.user.email,requestId},f.options);assert.deepEqual(await createInvitation(f.env,{shopId:target.shop.id,email:seller.user.email,requestId},f.options),invitation);
 await assert.rejects(createInvitation(f.env,{shopId:target.shop.id,email:'different@example.test',requestId},f.options),e=>e.status===409);
 const exchange=await f.call('auth/invitation',{method:'POST',data:{token:invitation.token}}),pending=f.cookies(exchange),wrongCookie=mergeCookies(f.cookies(otherResponse),pending);
 const denied=await f.call('auth/invitation/accept',{method:'POST',cookie:wrongCookie,data:{}});assert.equal(denied.status,403);assert.equal((await(await f.call('session',{cookie:wrongCookie})).json()).pendingInvitation,true);
 const tampered=pending.slice(0,-1)+(pending.endsWith('a')?'b':'a');assert.equal((await(await f.call('session',{cookie:tampered})).json()).pendingInvitation,false);
 const accepted=await f.call('auth/invitation/accept',{method:'POST',cookie:mergeCookies(f.cookies(sellerResponse),pending),data:{}});assert.equal(accepted.status,200);assert.equal((await accepted.json()).shop.id,target.shop.id);
 const fresh=await createInvitation(f.env,{shopId:target.shop.id,email:'new@example.test'},f.options),stored=await f.call('auth/invitation',{method:'POST',data:{token:fresh.token}});f.setTime(f.now()+1800001);assert.equal((await(await f.call('session',{cookie:f.cookies(stored)})).json()).pendingInvitation,false);
 f.setTime(f.now()+7*86400000);assert.equal((await f.signup('new@example.test',{invitationToken:fresh.token})).status,403);
});
test('racing signups cannot create orphan accounts or consume one invitation twice',async t=>{
 const f=await fixture(t),target=await(await f.signup('operator@example.test')).json(),invitation=await createInvitation(f.env,{shopId:target.shop.id,email:'seller@example.test'},f.options);
 const responses=await Promise.all([f.signup('seller@example.test',{invitationToken:invitation.token}),f.signup('seller@example.test',{invitationToken:invitation.token})]);assert.equal(responses.filter(r=>r.status===201).length,1);assert.ok(responses.filter(r=>r.status!==201).every(r=>[403,409].includes(r.status)));
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_accounts').get().n,2);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_shops').get().n,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_memberships').get().n,2);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_sessions').get().n,2);
});
test('racing retries of one operator invitation never revoke their shared authorization',async t=>{
 const f=await fixture(t),target=await(await f.signup('operator@example.test')).json(),data={shopId:target.shop.id,email:'seller@example.test',requestId:randomUUID()};
 const invitations=await Promise.all([createInvitation(f.env,data,f.options),createInvitation(f.env,data,f.options)]);assert.deepEqual(invitations[0],invitations[1]);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_invitations').get().n,1);assert.equal(f.db.prepare('SELECT revoked_at FROM v2_invitations').get().revoked_at,null);
 assert.equal((await f.signup('seller@example.test',{invitationToken:invitations[0].token})).status,201);
});

test('explicit assigned shop links still work beyond the session switcher limit',async t=>{
 const f=await fixture(t),signup=await f.signup(),cookie=f.cookies(signup),{user}=await signup.json();
 const foreign=await(await f.signup('other@example.test')).json();
 const add=f.db.prepare('INSERT INTO v2_shops(id,slug,name,created_at,updated_at) VALUES(?,?,?,?,?)');
 const assign=f.db.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'viewer',?)");
 const stamp='2099-01-01T00:00:00Z';
 for(let i=0;i<=100;i++){
  const id=randomUUID(),slug='assigned-'+String(i).padStart(3,'0');
  add.run(id,slug,slug,stamp,stamp);assign.run(id,user.id,stamp);
 }
 const base=await(await f.call('session',{cookie})).json();
 assert.equal(base.shops.length,100);assert.ok(!base.shops.some(shop=>shop.slug==='assigned-100'));
 const direct=await(await f.call('session?shopSlug=assigned-100',{cookie})).json();
 assert.equal(direct.shops.length,100);assert.equal(direct.shop.slug,'assigned-100');assert.equal(direct.shop.membershipRole,'viewer');
 assert.ok(direct.shops.some(shop=>shop.id===direct.shop.id));
 const unknown=await(await f.call('session?shopSlug='+foreign.shop.slug,{cookie})).json();
 assert.deepEqual(unknown,{...base,shop:null});
});
