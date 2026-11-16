import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetricsTracker, sourceChannel } from '../preview/metrics.js';
const productId='12345678-1234-4234-8234-123456789abc';
function fixture(options={}) {
  const doc=new EventTarget();doc.hidden=false;doc.referrer='https://www.instagram.com/';
  const win=new EventTarget();win.location={href:'https://catalog.example/s/test-shop?utm_source=instagram&secret=never-send'};
  const cache=new Map(),requests=[],timers=new Map();let time=100000,sequence=0;
  const storage={getItem:key=>cache.get(key)||null,setItem:(key,value)=>cache.set(key,value)};
  const tracker=createMetricsTracker({shopSlug:'test-shop',document:doc,window:win,navigator:{webdriver:false},storage,now:()=>time,setTimer:callback=>{timers.set(++sequence,callback);return sequence;},clearTimer:key=>timers.delete(key),fetch:async(url,request)=>{requests.push({url,request,body:JSON.parse(request.body)});return new Response(null,{status:202});},...options});
  return {tracker,doc,win,requests,cache,timers,setTime:value=>{time=value;}};
}
test('source attribution retains only coarse channels, never raw referrer or campaign values',()=>{
  assert.equal(sourceChannel('https://shop.test/?utm_source=ig&token=secret'),'instagram');
  assert.equal(sourceChannel('https://shop.test/?utm_source=wa'),'whatsapp');
  assert.equal(sourceChannel('https://shop.test/?utm_source=private-person-name'),'other');
  assert.equal(sourceChannel('https://shop.test/','https://shop.test/s/one'),'direct');
  assert.equal(sourceChannel('https://shop.test/','https://l.instagram.com/?secret=x'),'instagram');
  assert.equal(sourceChannel('https://shop.test/','https://example.invalid/private-path'),'other');
});
test('session measurements deduplicate actions, project an allowlist and never include personal data',async()=>{
  const f=fixture();f.tracker.record('product-open',{productId,email:'never@example.invalid',search:'private text'});f.tracker.record('product-open',{productId});f.tracker.record('whatsapp-tap',{productId});f.tracker.record('whatsapp-tap');f.tracker.record('reel-play',{productId,mediaIndex:1});
  f.tracker.record('sale',{productId});f.tracker.record('product-open',{productId:'bad'});f.tracker.record('reel-play',{productId,mediaIndex:12});
  await f.tracker.flush();assert.equal(f.requests.length,1);const payload=f.requests[0].body;
  assert.equal(payload.events.length,5);assert.equal(payload.events.filter(e=>e.kind==='product-open').length,1);assert.deepEqual(Object.keys(payload).sort(),['events','sessionId','shopSlug']);
  assert.doesNotMatch(JSON.stringify(payload),/secret|never@|private text|referrer|https:/);assert.match(payload.sessionId,/^[a-f0-9-]{36}$/i);assert.equal(f.requests[0].request.credentials,'same-origin');f.tracker.dispose();
});
test('inactive sessions rotate after thirty minutes while background actions are ignored',async()=>{
  const f=fixture();await f.tracker.flush();const first=f.requests[0].body.sessionId;
  f.doc.hidden=true;f.tracker.record('product-open',{productId});await f.tracker.flush();assert.equal(f.requests.length,1);
  f.doc.hidden=false;f.setTime(100000+31*60000);f.tracker.record('product-open',{productId});await f.tracker.flush();
  assert.notEqual(f.requests[1].body.sessionId,first);assert.deepEqual(f.requests[1].body.events.map(e=>e.kind),['visit','product-open']);f.tracker.dispose();
});
test('retry keeps original event IDs and stops after a bounded number of failures',async()=>{
  const requests=[];const f=fixture({fetch:async(url,request)=>{requests.push(JSON.parse(request.body));return new Response(null,{status:503});}});
  await f.tracker.flush();await f.tracker.flush();await f.tracker.flush();await f.tracker.flush();assert.equal(requests.length,3);assert.equal(requests[0].events[0].id,requests[2].events[0].id);f.tracker.dispose();
});
test('headless tests and unsupported store routes do not send audience measurements',async()=>{
  for(const options of [{navigator:{webdriver:true}},{shopSlug:''},{shopSlug:'bad/path'}]){let calls=0;const f=fixture({...options,fetch:async()=>{calls++;return new Response(null,{status:202});}});await f.tracker.flush();f.tracker.record('visit');await f.tracker.flush();assert.equal(calls,0);f.tracker.dispose();}
});
test('card impressions require one second at half visibility and are cancelled on backgrounding',async()=>{
  let observerCallback;class Observer{constructor(callback){observerCallback=callback;}observe(){}unobserve(){}disconnect(){}}
  const doc=new EventTarget();doc.hidden=false;const win=new EventTarget();win.location={href:'https://catalog.example/s/test-shop'};win.IntersectionObserver=Observer;
  const f=fixture({document:doc,window:win});await f.tracker.flush();const card={dataset:{productId}};f.tracker.observeCards([card]);
  observerCallback([{target:card,isIntersecting:true,intersectionRatio:0.6}]);doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));assert.equal(f.timers.size,0);
  doc.hidden=false;observerCallback([{target:card,isIntersecting:true,intersectionRatio:0.6}]);const callbacks=[...f.timers.values()];for(const callback of callbacks)callback();await f.tracker.flush();assert.equal(f.requests.at(-1).body.events[0].kind,'impression');f.tracker.dispose();
});
