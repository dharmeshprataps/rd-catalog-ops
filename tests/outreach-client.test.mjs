import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {main,createOutreachClient,normalizeOutreachProfile} from '../scripts/prepare-outreach.mjs';
const settings={TRYON_SITE_ORIGIN:'https://catalog.example',TRYON_BRIDGE_SECRET:'x'.repeat(64)};
const prospect=overrides=>({id:randomUUID(),profileHandle:'sample.shop',profileUrl:'https://www.instagram.com/sample.shop/',shopSlug:'ig-sample-shop',previewToken:'a'.repeat(64),previewPath:`/preview/${'a'.repeat(64)}`,status:'preparing',job:{id:randomUUID(),status:'queued',limit:30,collected:0,analyzed:0,total:0,created:0,reused:0,error:''},...overrides});
test('outreach accepts a handle or profile URL and rejects non-profile targets before sending',async()=>{
  for(const value of ['@Sample.Shop','Sample.Shop','https://instagram.com/Sample.Shop/?tracking=yes'])assert.deepEqual(normalizeOutreachProfile(value),{handle:'sample.shop',url:'https://www.instagram.com/sample.shop/'});
  let calls=0;const client=createOutreachClient({settings,fetch:async()=>{calls++;throw Error('Must not call');}});
  for(const input of ['https://evil.test/sample','https://instagram.com/reel/ABC/','https://u:p@instagram.com/sample','https://instagram.com:444/shop','@stories',''])await assert.rejects(client.prepare(input));
  assert.equal(calls,0);
});
test('outreach uses a fixed authenticated origin and reuses the exact request after a transient failure',async()=>{
  const calls=[],p=prospect(),client=createOutreachClient({settings,wait:async()=>{},fetch:async(url,options)=>{calls.push({url,options});return calls.length===1?Response.json({error:'Temporary'}, {status:503}):Response.json({prospect:p,created:true});}});
  const id=randomUUID(),result=await client.prepare('@Sample.Shop',id);
  assert.equal(calls.length,2);assert.equal(calls[0].url,'https://catalog.example/api/platform/instagram-imports/bridge/prospects/prepare');
  assert.equal(calls[0].options.redirect,'error');assert.equal(calls[0].options.credentials,'omit');assert.equal(calls[0].options.body,calls[1].options.body);
  assert.deepEqual(JSON.parse(calls[0].options.body),{profileUrl:p.profileUrl,requestId:id});assert.equal(result.prospect.id,p.id);assert.equal(result.outreachDraft,undefined);
});
test('completed preparation returns a same-site preview and draft text without sending outreach',async()=>{
  const p=prospect();p.status='ready';p.job.status='completed';const calls=[];
  const client=createOutreachClient({settings,fetch:async(url,options)=>{calls.push({url,body:options.body});return Response.json({prospect:p,created:false});}});
  const result=await client.prepare('@sample.shop');assert.equal(result.created,false);assert.equal(result.previewUrl,`https://catalog.example${p.previewPath}`);assert.match(result.outreachDraft,/independent demo/);assert.match(result.outreachDraft,/awaiting your confirmation/);
  assert.equal(calls.length,1);assert.match(calls[0].url,/\/prospects\/prepare$/);
});
test('preview path substitution, wrong profile and a premature ready status fail closed',async()=>{
  for(const change of [{previewPath:'https://evil.test/steal'},{profileHandle:'wrong.shop'},{previewToken:'short'},{status:'ready'},{job:{id:randomUUID(),status:'queued',limit:100}}]){
    const client=createOutreachClient({settings,fetch:async()=>Response.json({prospect:prospect(change),created:true})});
    await assert.rejects(client.prepare('@sample.shop'));
  }
});
test('list and status read the registered prospect without submitting a fresh preparation',async()=>{
  const p=prospect({status:'revoked'}),calls=[],client=createOutreachClient({settings,fetch:async(url,options)=>{calls.push({url,data:JSON.parse(options.body)});return Response.json(url.endsWith('/list')?{prospects:[p]}:{prospect:p});}});
  const all=await client.list(),one=await client.status(p.id);assert.equal(all[0].prospect.id,p.id);assert.equal(one.prospect.id,p.id);
  assert.match(calls[0].url,/\/list$/);assert.deepEqual(calls[0].data,{});assert.match(calls[1].url,/\/status$/);assert.deepEqual(calls[1].data,{prospectId:p.id});
});

test('first contact shows both prices and the public demo without a bridge or import', async()=>{
  const draft=await main(['--intro','@sample.shop'],{root:'/nonexistent-outreach-fixture',environment:{},log:()=>{},fetch:()=>assert.fail('unexpected bridge call')});
  assert.match(draft.outreachDraft,/Pehla mahina ₹99, phir ₹149\/month/);
  assert.equal(new URL(draft.previewUrl).pathname,'/');
  assert.ok(draft.outreachDraft.includes(draft.previewUrl));
  assert.equal(draft.dmStatus,undefined);
  await assert.rejects(main(['@sample.shop','--send-dm']),/after a positive reply/);
  await assert.rejects(main(['--intro','--list','@sample.shop']),/one outreach action/);
});
