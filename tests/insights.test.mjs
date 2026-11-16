import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { readFile,readdir } from 'node:fs/promises';
import { handleInsightsRequest } from '../platform/backend/insights.mjs';
import { handlePlatformRequest } from '../platform/backend/service.mjs';

const origin='https://catalog.example',directory=new URL('../platform/hosted/drizzle/',import.meta.url);
const migrations=(await Promise.all((await readdir(directory)).filter(name=>name.endsWith('.sql')).sort().map(name=>readFile(new URL(name,directory),'utf8')))).join('\n');
async function fixture(t){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');db.exec(migrations);t.after(()=>db.close());let now=Date.parse('2026-11-16T12:00:00Z');
 const DB={prepare(sql){let values=[];const statement={bind(...args){values=args;return statement;},async first(){return db.prepare(sql).get(...values)||null;},async all(){return {results:db.prepare(sql).all(...values)};},async run(){return {meta:{changes:db.prepare(sql).run(...values).changes}};}};return statement;},async batch(statements){db.exec('BEGIN IMMEDIATE');try{const result=[];for(const statement of statements)result.push(await statement.run());db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const env={DB},options={now:()=>now};
 const raw=(path,{method='GET',user=null,data,headers={},requestOrigin=origin,body}={})=>new Request(origin+path,{method,headers:{...(user?{'oai-authenticated-user-id':user}:{}),...data?{'content-type':'application/json'}:{},...method!=='GET'&&requestOrigin?{origin:requestOrigin}:{},'user-agent':'Mozilla/5.0',...headers},body:data===undefined?body:JSON.stringify(data)});
 const request=(path,opts)=>handleInsightsRequest(raw(path,opts),env,options);
 const platform=async(path,opts={})=>{const r=await handlePlatformRequest(raw('/api/platform/'+path,opts),env,{now:()=>new Date(now)});assert.ok(r.ok,await r.clone().text());return r.json();};
 const shop=(await platform('shop',{method:'POST',user:'owner',data:{name:'Owner shop',slug:'owner-shop',whatsappNumber:'919876543210'}})).shop;
 const other=(await platform('shop',{method:'POST',user:'other',data:{name:'Other shop',slug:'other-shop',whatsappNumber:'919876543211'}})).shop;
 const facts={title:'Pink lehenga',price:'6500',sizes:'M,L',fabric:'Silk',work:'Embroidery',availability:'in-stock',factsConfirmed:true,status:'published',reelUrl:'https://www.instagram.com/reel/Source001/'};
 const {reelUrl,...galleryFacts}=facts;
 const p1=(await platform('products',{method:'POST',user:'owner',data:{...galleryFacts,reels:[{url:reelUrl},{url:'https://www.instagram.com/reel/Source002/'}]}})).product;
 const p2=(await platform('products',{method:'POST',user:'owner',data:{...facts,title:'Blue lehenga'}})).product;
 const draft=(await platform('products',{method:'POST',user:'owner',data:{title:'Private product'}})).product;
 const foreign=(await platform('products',{method:'POST',user:'other',data:facts})).product;
 const event=(kind,extra={})=>({id:randomUUID(),kind,...extra});
 const ingest=(events,extra={})=>request('/api/platform/metrics/events',{method:'POST',data:{shopSlug:'owner-shop',sessionId:randomUUID(),events,...extra}});
 const report=(days=7,user='owner')=>request('/api/platform/insights?days='+days,{user});
 return {db,DB,env,options,shop,other,p1,p2,draft,foreign,event,ingest,request,report,now:()=>now,setTime(time){now=time;}};
}
test('new seller reports contain zero audience metrics and current content health, with no invented history',async t=>{
 const f=await fixture(t),response=await f.report();assert.equal(response.status,200);const data=await response.json();assert.deepEqual(data.summary,{visits:0,productViewSessions:0,whatsappSessions:0,productOpens:0,whatsappTaps:0,enquiryIntentRate:null});assert.equal(data.daily.length,7);assert.equal(data.daily.reduce((n,row)=>n+row.visits,0),0);assert.deepEqual(data.products,[]);assert.deepEqual(data.sources,[]);assert.equal(data.health.drafts,1);assert.equal(data.health.published,2);assert.equal(data.health.missingWhatsapp,false);assert.equal(data.health.import.total,0);
});
test('content health includes fully filled drafts that still need seller confirmation',async t=>{
 const f=await fixture(t);
 f.db.prepare("UPDATE products SET title='Complete dress',price='6500',sizes_json='\"M, L\"',fabric='Silk',work='Embroidery',availability='in-stock',facts_confirmed=0 WHERE id=?").run(f.draft.id);
 const pending=await(await f.report()).json();assert.equal(pending.health.missingDetails,1,'Filled facts remain unconfirmed until the seller explicitly reviews them');
 f.db.prepare('UPDATE products SET facts_confirmed=1 WHERE id=?').run(f.draft.id);
 const confirmed=await(await f.report()).json();assert.equal(confirmed.health.missingDetails,0);
 f.db.prepare("UPDATE products SET status='archived',facts_confirmed=0 WHERE id=?").run(f.draft.id);
 const archived=await(await f.report()).json();assert.equal(archived.health.missingDetails,0,'Archived products are outside the active collection task list');
});
test('events deduplicate by anonymous session and action while reports expose only tenant-owned aggregates',async t=>{
 const f=await fixture(t),sessionId=randomUUID(),events=[f.event('visit',{source:'instagram'}),f.event('impression',{productId:f.p1.id}),f.event('product-open',{productId:f.p1.id}),f.event('whatsapp-tap',{productId:f.p1.id}),f.event('reel-play',{productId:f.p1.id,mediaIndex:0})];
 const first=await f.ingest(events,{sessionId});assert.equal(first.status,202);assert.equal((await first.json()).accepted,5);
 const replay=await f.ingest(events,{sessionId});assert.deepEqual(await replay.json(),{accepted:0,ignored:5});
 const repeated=await f.ingest(events.map(e=>({...e,id:randomUUID()})),{sessionId});assert.equal((await repeated.json()).accepted,0);
 const data=await(await f.report()).json();assert.deepEqual(data.summary,{visits:1,productViewSessions:1,whatsappSessions:1,productOpens:1,whatsappTaps:1,enquiryIntentRate:100});assert.deepEqual(data.products,[{id:f.p1.id,title:f.p1.title,impressions:1,opens:1,whatsappTaps:1,reelPlays:1,openRate:100,enquiryIntentRate:100}]);assert.deepEqual(data.sources,[{source:'instagram',visits:1,whatsappSessions:1}]);
 const other=await(await f.report(7,'other')).json();assert.equal(other.summary.visits,0);assert.deepEqual(other.products,[]);
 const rows=JSON.stringify(f.db.prepare('SELECT * FROM metric_sessions').all())+JSON.stringify(f.db.prepare('SELECT * FROM metric_events').all());for(const value of [sessionId,events[0].id,'Mozilla','owner@example.com','http'])assert.equal(rows.includes(value),false);assert.match(f.db.prepare('SELECT session_hash FROM metric_sessions').get().session_hash,/^[a-f0-9]{64}$/);
});
test('shop-level WhatsApp taps and direct product links use honest denominators rather than inflated rates',async t=>{
 const f=await fixture(t);await f.ingest([f.event('visit'),f.event('whatsapp-tap')]);await f.ingest([f.event('visit'),f.event('product-open',{productId:f.p1.id})]);
 await f.ingest([f.event('visit'),f.event('impression',{productId:f.p1.id}),f.event('product-open',{productId:f.p1.id}),f.event('whatsapp-tap',{productId:f.p1.id})]);
 const data=await(await f.report()).json();assert.equal(data.summary.visits,3);assert.equal(data.summary.productViewSessions,2);assert.equal(data.summary.whatsappSessions,2);assert.equal(data.summary.enquiryIntentRate,66.7);assert.equal(data.products[0].openRate,100);assert.equal(data.products[0].enquiryIntentRate,50);assert.equal(data.products[0].opens,2);
});
test('metrics reject foreign/private products, unknown payload fields, arbitrary sources and oversized batches before writes',async t=>{
 const f=await fixture(t),invalid=[f.event('product-open',{productId:f.draft.id}),f.event('product-open',{productId:f.foreign.id}),f.event('product-open',{productId:randomUUID()}),f.event('visit',{source:'https://private.example/profile'}),f.event('visit',{email:'person@example.com'}),f.event('visit',{timestamp:'2030-01-01'}),f.event('reel-play',{productId:f.p1.id,mediaIndex:2}),f.event('product-open'),f.event('product-open',{productId:f.p1.id,source:'instagram'}),f.event('whatsapp-tap',{mediaIndex:0})];
 for(const event of invalid)assert.equal((await f.ingest([event])).status,400);
 assert.equal((await f.ingest(Array.from({length:21},()=>f.event('visit')))).status,400);assert.equal((await f.ingest([f.event('visit')],{customerId:'private-person'})).status,400);assert.equal((await f.ingest([f.event('visit')],{sessionId:'private-id'})).status,400);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM metric_sessions').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM metric_events').get().n,0);
});
test('same-origin JSON is required and owner previews/obvious bots are ignored without recording identity',async t=>{
 const f=await fixture(t),data={shopSlug:'owner-shop',sessionId:randomUUID(),events:[f.event('visit')]};
 for(const requestOrigin of [null,'https://evil.example','null'])assert.equal((await f.request('/api/platform/metrics/events',{method:'POST',data,requestOrigin})).status,403);
 assert.equal((await f.request('/api/platform/metrics/events',{method:'POST',data,headers:{'sec-fetch-site':'cross-site'}})).status,403);
 assert.equal((await f.request('/api/platform/metrics/events',{method:'POST',data,headers:{'content-type':'text/plain'}})).status,415);
 for(const opts of [{user:'owner'},{headers:{'user-agent':'Googlebot'}},{headers:{'user-agent':'HeadlessChrome'}}]){const r=await f.request('/api/platform/metrics/events',{method:'POST',data,...opts});assert.equal(r.status,202);assert.deepEqual(await r.json(),{accepted:0,ignored:1});}
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM metric_events').get().n,0);
});
test('seller insights require genuine owner identity and never accept another shop selector or arbitrary window',async t=>{
 const f=await fixture(t);assert.equal((await f.request('/api/platform/insights')).status,401);assert.equal((await f.report(7,'new-person')).status,404);assert.equal((await f.report(31)).status,400);assert.equal((await f.request('/api/platform/insights?shopSlug=other-shop',{user:'owner'})).status,400);assert.equal((await f.request('/api/platform/insights?days=7&days=30',{user:'owner'})).status,400);assert.equal((await f.request('/api/platform/insights',{method:'POST',user:'owner',data:{}})).status,405);assert.equal((await f.request('/api/platform/metrics/events')).status,405);
});
test('30 day retention cleanup cascades expired events and seven-day reports exclude older observations',async t=>{
 const f=await fixture(t),now=f.now();f.setTime(now-31*86400000);await f.ingest([f.event('visit')]);f.setTime(now-10*86400000);await f.ingest([f.event('visit')]);f.setTime(now);await f.ingest([f.event('visit')]);
 const seven=await(await f.report()).json();assert.equal(seven.summary.visits,1);const month=await(await f.report(30)).json();assert.equal(month.summary.visits,2);assert.equal(month.daily.length,30);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM metric_sessions').get().n,2);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM metric_events').get().n,2);
});
test('session and event quotas fence concurrent submissions and preserve already accepted sessions',async t=>{
 const f=await fixture(t),day='2026-11-16';for(let i=0;i<1000;i++)f.db.prepare('INSERT INTO metric_sessions(session_hash,shop_id,day,source,created_at) VALUES(?,?,?,?,?)').run(String(i).padStart(64,'0'),f.shop.id,day,'direct',f.now());
 const results=await Promise.all([f.ingest([f.event('visit')]),f.ingest([f.event('visit')])]);for(const result of results)assert.deepEqual(await result.json(),{accepted:0,ignored:1});assert.equal(f.db.prepare('SELECT COUNT(*) n FROM metric_sessions').get().n,1000);
});
test('one anonymous session cannot exceed 100 distinct event slots across repeated or concurrent batches',async t=>{
 const f=await fixture(t),sessionId=randomUUID(),products=[];
 for(let index=0;index<40;index++){const id=randomUUID();f.db.prepare("INSERT INTO products(id,shop_id,title,status,created_at,updated_at) VALUES(?,?,?,'published','2026-11-16','2026-11-16')").run(id,f.shop.id,`Product ${index}`);products.push(id);}
 const events=[f.event('visit'),...products.flatMap(productId=>['impression','product-open','whatsapp-tap'].map(kind=>f.event(kind,{productId})))];let accepted=0;
 for(let index=0;index<events.length;index+=20){const response=await f.ingest(events.slice(index,index+20),{sessionId});assert.equal(response.status,202);accepted+=(await response.json()).accepted;}
 assert.equal(accepted,100);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM metric_events').get().n,100);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM metric_sessions').get().n,1);
 const attempts=await Promise.all([f.ingest([f.event('whatsapp-tap')],{sessionId}),f.ingest([f.event('reel-play',{productId:f.p1.id,mediaIndex:1})],{sessionId})]);for(const response of attempts)assert.equal((await response.json()).accepted,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM metric_events').get().n,100);
});
test('event ingestion is bounded and storage errors never disclose provider details',async t=>{
 const f=await fixture(t),r=await f.request('/api/platform/metrics/events',{method:'POST',body:'x'.repeat(17000),headers:{'content-type':'application/json'}});assert.equal(r.status,413);
 const missing=await handleInsightsRequest(new Request(origin+'/api/platform/insights'),{});assert.equal(missing.status,503);const DB=f.env.DB;f.env.DB={...DB,prepare(){throw Error('private database password');}};const failed=await f.report();assert.equal(failed.status,503);assert.equal((await failed.text()).includes('password'),false);
});
