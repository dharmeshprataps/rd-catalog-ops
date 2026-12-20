import test from 'node:test';
import assert from 'node:assert/strict';
import {productUrl,shareProduct,copyProduct,collectionUrl,copyCollection,shareCollection,shareableCollections,restoreSampleLink,createProductNavigation} from '../web/sharing.mjs';
const origin='https://catalog.example',one='a1111111-1111-4111-8111-111111111111',two='b2222222-2222-4222-8222-222222222222',other='c3333333-3333-4333-8333-333333333333';

test('product links are canonical item URLs and reject invalid path, identity and origin input',()=>{
 assert.equal(productUrl('my-shop',one,origin+'/seller?private=yes'),`${origin}/v2/s/my-shop?product=${one}`);
 for(const slug of ['../other','my-shop?preview=true','/other','https://elsewhere.example','UPPERCASE','ab',''])assert.throws(()=>productUrl(slug,one,origin),TypeError);
 for(const id of ['not-a-product',one+'?private=true','../draft',null])assert.throws(()=>productUrl('my-shop',id,origin),TypeError);
 for(const base of ['javascript:alert(1)','file:///tmp/private','https://user:password@catalog.example'])assert.throws(()=>productUrl('my-shop',one,base),TypeError);
});

test('product links preserve every supported saved shop address exactly',()=>{
 const slugs=['a1z','bridal--store','a'+'-'.repeat(62)+'z'];
 for(const slug of slugs)assert.equal(new URL(productUrl(slug,one,origin)).pathname,'/v2/s/'+slug);
 for(const slug of ['ab','a'.repeat(65),'-shop','shop-','shop_name','a/another','shop%2dname','shöp','SHOP'])assert.throws(()=>productUrl(slug,one,origin),TypeError);
});

test('native sharing uses the published payload and user cancellation never copies as a side effect',async()=>{
 const sent=[],copied=[],input={slug:'my-shop',id:one,title:'Public dress'},navigator={share:async payload=>sent.push(payload),clipboard:{writeText:async value=>copied.push(value)}};
 assert.deepEqual(await shareProduct(input,{navigator,origin}),{status:'shared',url:productUrl('my-shop',one,origin)});assert.deepEqual(sent,[{title:'Public dress',url:productUrl('my-shop',one,origin)}]);assert.deepEqual(copied,[]);
 navigator.share=async()=>{throw Object.assign(Error('Cancelled'),{name:'AbortError'});};assert.equal((await shareProduct(input,{navigator,origin})).status,'cancelled');assert.deepEqual(copied,[]);
});

test('share failure falls back to a successful copy; denied or absent clipboard requires manual selection',async()=>{
 const copied=[],input={slug:'my-shop',id:one,title:'Public dress'},navigator={share:async()=>{throw Object.assign(Error('No activation'),{name:'NotAllowedError'});},clipboard:{writeText:async value=>copied.push(value)}};
 assert.equal((await shareProduct(input,{navigator,origin})).status,'copied');assert.deepEqual(copied,[productUrl('my-shop',one,origin)]);
 navigator.clipboard.writeText=async()=>{throw Error('Clipboard denied');};assert.equal((await shareProduct(input,{navigator,origin})).status,'manual');assert.equal((await copyProduct(input,{navigator,origin})).status,'manual');assert.equal((await copyProduct(input,{navigator:{},origin})).status,'manual');
 let shared=false;assert.equal((await copyProduct(input,{navigator:{share(){shared=true;},clipboard:{writeText:async()=>{}}},origin})).status,'copied');assert.equal(shared,false);
});

function fakeWindow(href,state={hostState:'preserved'}){
 const target=new EventTarget(),location={href},entries=[{url:href,state}],calls={push:0,replace:0,back:0};let index=0;
 function set(entry){location.href=entry.url;}
 const history={get state(){return entries[index].state;},pushState(value,unused,url){entries.splice(index+1);entries.push({url:new URL(url,location.href).href,state:value});index++;calls.push++;set(entries[index]);},replaceState(value,unused,url){entries[index]={url:new URL(url,location.href).href,state:value};calls.replace++;set(entries[index]);},back(){calls.back++;if(index>0){index--;set(entries[index]);target.dispatchEvent(new Event('popstate'));}},forward(){if(index+1<entries.length){index++;set(entries[index]);target.dispatchEvent(new Event('popstate'));}}};
 return{window:{location,history,addEventListener:target.addEventListener.bind(target),removeEventListener:target.removeEventListener.bind(target)},calls,entries};
}

test('opening products, Back and Forward keep one modal history entry and preserve unrelated URL/state',()=>{
 const f=fakeWindow(origin+'/v2/s/my-shop?ref=campaign#shop-products'),changes=[],nav=createProductNavigation({productIds:[one,two],window:f.window,onChange:(id,info)=>changes.push({id,...info})});
 assert.equal(nav.open(one),true);assert.equal(f.calls.push,1);assert.equal(new URL(f.window.location.href).searchParams.get('product'),one);assert.equal(f.window.history.state.hostState,'preserved');nav.open(one);assert.equal(f.calls.push,1);
 nav.open(two);assert.equal(f.calls.push,1);assert.equal(new URL(f.window.location.href).searchParams.get('product'),two);nav.close();assert.equal(nav.current(),null);assert.equal(f.calls.back,1);assert.equal(new URL(f.window.location.href).searchParams.get('ref'),'campaign');assert.equal(new URL(f.window.location.href).hash,'#shop-products');f.window.history.forward();assert.equal(nav.current(),two);assert.equal(changes.at(-1).id,two);nav.dispose();
});

test('closing a directly opened or reloaded product replaces only the item parameter and stays in the shop',()=>{
 const f=fakeWindow(origin+`/v2/s/my-shop?product=${one}&ref=direct#details`),changes=[],nav=createProductNavigation({productIds:[one],window:f.window,onChange:id=>changes.push(id)});assert.equal(nav.current(),one);nav.close();assert.equal(f.calls.back,0);assert.equal(f.calls.replace,1);assert.equal(f.window.location.href,origin+'/v2/s/my-shop?ref=direct#details');assert.deepEqual(changes,[one,null]);nav.dispose();
});

test('unknown item links expose only unavailable state and disposed controllers cannot reopen or navigate',()=>{
 const f=fakeWindow(origin+`/v2/s/my-shop?product=${other}`),changes=[],nav=createProductNavigation({productIds:[one,two],window:f.window,onChange:(id,info)=>changes.push({id,...info})});assert.deepEqual(changes,[{id:null,unavailable:true}]);assert.equal(nav.open(other),false);assert.equal(f.calls.push,0);nav.close();assert.deepEqual(changes.at(-1),{id:null,unavailable:false});nav.open(one);const before=changes.length;nav.dispose();f.window.history.back();assert.equal(changes.length,before);assert.equal(nav.open(two),false);const url=f.window.location.href;nav.close();assert.equal(f.window.location.href,url);
});

test('retained product links resolve only against the live snapshot and preserve normal navigation',()=>{
 const sampleId='product-0123456789ab',snapshot={products:[{id:one}],legacyProductIds:{[sampleId]:one}};
 const original=origin+'/v2/s/my-shop?ref=old#'+sampleId;
 const f=fakeWindow(original);
 restoreSampleLink(snapshot,f.window);
 assert.equal(f.window.location.href, origin+'/v2/s/my-shop?ref=old&product='+one);
 assert.equal(f.calls.replace,1);
 assert.equal(f.entries.length,1);
 for(const aliases of [{}, {[sampleId]:other}, {[sampleId]:'irrelevant'}]){
  const removed=fakeWindow(original);
  restoreSampleLink({...snapshot,legacyProductIds:aliases},removed.window);
  assert.equal(new URL(removed.window.location.href).searchParams.get('product'),'unavailable');
 }
 for(const suffix of ['#shop-products','?product='+two+'#'+sampleId]){
  const canonical=fakeWindow(origin+'/v2/s/my-shop'+suffix);
  restoreSampleLink(snapshot,canonical.window);
  assert.equal(canonical.calls.replace,0);
 }
});

test('collection sharing produces a clean, stable link with native, clipboard and manual fallbacks', async () => {
 const input = {slug:'my--shop', id:one, title:'Bridal edit'}, base = origin + '/seller/another?preview=private#draft';
 const expected = origin + '/v2/s/my--shop?collection=' + one;
 assert.equal(collectionUrl(input.slug, input.id, base), expected);
 assert.throws(() => collectionUrl(input.slug, 'a-draft-title', base), TypeError);
 assert.throws(() => collectionUrl('invalid/shop', one, base), TypeError);
 let copied = '', shares = 0;
 const navigator = {share:async payload => { shares++; assert.deepEqual(payload,{title:'Bridal edit',url:expected}); },clipboard:{writeText:async url => { copied=url; }}};
 assert.equal((await shareCollection(input,{navigator,origin:base})).status,'shared');
 assert.equal((await copyCollection(input,{navigator,origin:base})).status,'copied');
 assert.equal(copied,expected); assert.equal(shares,1);
 navigator.share=async()=>{throw Object.assign(Error('Cancelled'),{name:'AbortError'});};copied='';
 assert.equal((await shareCollection(input,{navigator,origin:base})).status,'cancelled');assert.equal(copied,'');
 assert.deepEqual(await shareCollection(input,{navigator:{},origin:base}),{status:'manual',url:expected});
});

test('opening and closing a dress preserves the selected collection through history and reload', () => {
 const f=fakeWindow(origin+'/v2/s/my-shop?ref=dm#shop-products');
 const changes=[],collectionChanges=[];
 const options={window:f.window,productIds:[one,two],collectionIds:[other],collectionProducts:new Map([[other,[one]]]),
  onChange:(id,info)=>changes.push({id,...info}),onCollectionChange:(id,info)=>collectionChanges.push({id,...info})};
 const nav=createProductNavigation(options);
 assert.equal(nav.selectCollection(other),true);
 assert.equal(nav.selectCollection(other),true);
 assert.equal(nav.open(two),false);
 assert.equal(nav.open(one),true);
 nav.close();assert.equal(nav.current(),null);
 assert.equal(new URL(f.window.location.href).searchParams.get('collection'),other);
 f.window.history.back();assert.deepEqual(collectionChanges.at(-1),{id:null,unavailable:false});
 f.window.history.forward();assert.equal(collectionChanges.at(-1).id,other);
 f.window.history.forward();assert.equal(nav.current(),one);
 nav.dispose();
 const reloaded=createProductNavigation(options);reloaded.close();
 const url=new URL(f.window.location.href);assert.equal(url.searchParams.get('collection'),other);assert.equal(url.searchParams.get('ref'),'dm');assert.equal(url.hash,'#shop-products');
 assert.equal(f.window.history.state.hostState,'preserved');assert.equal(reloaded.selectCollection(two),false);
 reloaded.dispose();assert.equal(reloaded.selectCollection(null),false);
});

test('unknown collections and nonmember dresses require recovery before opening an unrelated item', () => {
 for(const [rawCollection,expected,unknown] of [[one,null,true],['',null,true],[other,other,false]]){
  const f=fakeWindow(origin+'/v2/s/my-shop?collection='+rawCollection+'&product='+two);
  const events=[];
  const nav=createProductNavigation({window:f.window,productIds:[one,two],collectionIds:[other],collectionProducts:new Map([[other,[one]]]),
   onCollectionChange:(id,info)=>events.push(['collection',id,info.unavailable]),onChange:(id,info)=>events.push(['product',id,info.unavailable])});
  assert.deepEqual(events,[['collection',expected,unknown],['product',null,true]]);
  assert.equal(nav.open(two),false);assert.equal(nav.selectCollection(null),true);
  assert.equal(new URL(f.window.location.href).search,'');assert.equal(nav.open(two),true);
  nav.dispose();
 }
});

test('share eligibility uses published product membership and the products section', () => {
 const saved={id:other,name:'Bridal edit',productIds:[one]},draft={id:two,name:'Unpublished',productIds:[two]};
 const snapshot={products:[{id:one,status:'active'},{id:two,status:'draft'}],collections:[saved,draft]};
 assert.deepEqual(shareableCollections(snapshot),[saved]);
 snapshot.theme={sections:[{id:'products',enabled:true},{id:'collections',enabled:false}]};
 assert.deepEqual(shareableCollections(snapshot),[saved]);
 snapshot.theme.sections[0].enabled=false;assert.deepEqual(shareableCollections(snapshot),[]);
});

test('a recognised collection without membership data cannot open an arbitrary dress', () => {
 const f=fakeWindow(origin+'/v2/s/my-shop?collection='+one+'&product='+two);
 const nav=createProductNavigation({window:f.window,productIds:[two],collectionIds:[one],onChange(){}});
 assert.equal(nav.current(),null);assert.equal(nav.open(two),false);
 nav.selectCollection(null);assert.equal(nav.open(two),true);nav.dispose();
});
