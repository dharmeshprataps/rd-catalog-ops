import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createMemoryRepository } from '../platform/backend/repository.mjs';
import { handlePlatformRequest } from '../platform/backend/service.mjs';
import { handleStorefrontRequest,shopReadModel,demoReadModel } from '../platform/backend/storefront-bff.mjs';
import { validateStorefront } from '../preview/contract.js';

const origin='https://catalog.example';
const shopId='11111111-1111-4111-8111-111111111111';
const productId='22222222-2222-4222-8222-222222222222';
const mediaId='33333333-3333-4333-8333-333333333333';
const shop={id:shopId,owner_user_id:'owner',slug:'test-shop',name:'Test shop',instagram_handle:'test',whatsapp_number:'919876543210',description:'From the seller',created_at:'2026-11-15',updated_at:'2026-11-15',layout:{script:'not permitted'}};
const product={id:productId,shop_id:shopId,title:'Original dress',description:'Silk outfit',price:'5000',sizes_json:'["M","L"]',fabric:'Silk',work:'Embroidery',availability:'In stock',colour:'Pink',category:'Lehenga',reel_url:'https://www.instagram.com/reel/AbC_123/?tracking=1',photo_media_id:mediaId,video_media_id:null,status:'published',facts_confirmed:1,version:1,created_at:'2026-11-15',updated_at:'2026-11-15',html:'<script>private</script>',owner_secret:'private'};
const offline=async()=>({available:false,reason:'Mac offline',requiresSignIn:true,maxPhotoBytes:8*1024*1024});
function fixture(extra=[]){const repository=createMemoryRepository({shops:[shop],products:[product,...extra],media:[{id:mediaId,shop_id:shopId,kind:'photo',mime_type:'image/png',byte_size:120,object_key:'private-object-key'}]});return{repository,options:{repository,tryonCapability:offline}};}
const request=(path,method='GET')=>new Request(`${origin}/api/storefront/v1/${path}`,{method});

test('BFF projects one versioned data-only read model accepted by the fixed storefront',async()=>{
 const f=fixture();const response=await handleStorefrontRequest(request('shops/test-shop'),{},f.options);
 assert.equal(response.status,200);const model=await response.json();validateStorefront(model,{mode:'shop',slug:'test-shop'});
 assert.deepEqual(Object.keys(model),['schemaVersion','mode','shop','products','capabilities']);
 assert.equal(model.products[0].sizes,'M; L');
 assert.equal(model.products[0].reels[0].url,'https://www.instagram.com/reel/AbC_123/');
 const serialized=JSON.stringify(model);
 for(const secret of ['owner_user_id','owner_secret','private-object-key','facts_confirmed','layout','<script>private'])assert.equal(serialized.includes(secret),false,secret);
 assert.equal(response.headers.get('cache-control'),'no-store');
});
test('unpublished and wrong-tenant records are never part of the storefront read model',async()=>{
 const f=fixture([{...product,id:'draft',status:'draft'},{...product,id:'archive',status:'archived'},{...product,id:'other',shop_id:'other-shop'}]);
 const model=await shopReadModel('test-shop',{},f.options);assert.deepEqual(model.products.map(p=>p.id),[productId]);
 const result=await handleStorefrontRequest(request('shops/missing-shop'),{},f.options);assert.equal(result.status,404);
 const hostile=await handleStorefrontRequest(request('shops/test-shop?includeDrafts=true&layout=custom'),{},f.options);
 assert.equal((await hostile.json()).products.length,1);
});
test('BFF is strictly read-only, including for authenticated callers',async()=>{
 const f=fixture();for(const method of ['POST','PUT','PATCH','DELETE']){const response=await handleStorefrontRequest(request('shops/test-shop',method),{},f.options);assert.equal(response.status,405);assert.equal(response.headers.get('allow'),'GET, HEAD');}
 const response=await handleStorefrontRequest(request('shops/test-shop','HEAD'),{},f.options);assert.equal(response.status,200);assert.equal(await response.text(),'');
 assert.equal((await handleStorefrontRequest(request('shops/../private'),{},f.options)).status,404);
});
test('manual backend changes are immediately visible without regenerating any frontend file',async()=>{
 const f=fixture();const files=['index.html','app.js','styles.css'];
 const hashes=async()=>Promise.all(files.map(async name=>createHash('sha256').update(await readFile(new URL(`../preview/${name}`,import.meta.url))).digest('hex')));
 const before=await hashes();
 const response=await handlePlatformRequest(new Request(`${origin}/api/platform/products/${productId}`,{method:'PATCH',headers:{origin,'content-type':'application/json','oai-authenticated-user-id':'owner','oai-authenticated-user-email':'seller@example.com'},body:JSON.stringify({title:'Updated in the backend',version:1,factsConfirmed:true})}),{}, {repository:f.repository});
 assert.equal(response.status,200,await response.clone().text());
 const current=await(await handleStorefrontRequest(request('shops/test-shop'),{},f.options)).json();assert.equal(current.products[0].title,'Updated in the backend');
 assert.deepEqual(await hashes(),before);
});
test('Mac outages do not take the catalogue down and raw backend failures stay private',async()=>{
 const f=fixture();const model=await shopReadModel('test-shop',{}, {...f.options,tryonCapability:async()=>{throw Error('private secret');}});
 assert.equal(model.products.length,1);assert.equal(model.capabilities.tryOn.available,false);validateStorefront(model,{mode:'shop',slug:'test-shop'});
 const failed=await handleStorefrontRequest(request('shops/test-shop'),{}, {repository:{async getShopBySlug(){throw Error('private SQL and secret');}}});assert.equal(failed.status,503);assert.equal((await failed.text()).includes('private SQL'),false);
});
test('the optional demonstration also crosses the same data-only BFF contract',async()=>{
 const fixture={seller:{name:'Demo seller',handle:'demo'},products:[{id:'demo-piece',title:'Demo dress',price:null,design:{colour:'Pink',dupattas:['Blue','Pink']},photos:[{filename:'dress.jpg'}],reels:[{filename:'dress.mp4',url:'https://www.instagram.com/reel/AbC_123/?tracking=1'}],layout:'do not leak'}]};
 const model=demoReadModel(fixture);validateStorefront(model,{mode:'demo'});assert.equal(model.products[0].design.dupattas,'Blue; Pink');assert.equal(model.products[0].price,'');assert.equal(model.capabilities.tryOn.available,false);
 const response=await handleStorefrontRequest(request('demo'),{}, {demoCatalogue:fixture});assert.equal(response.status,200);assert.equal(JSON.stringify(await response.json()).includes('do not leak'),false);
 assert.equal((await handleStorefrontRequest(request('demo'))).status,404);
});
test('oversized catalogues fail explicitly instead of silently dropping backend products',async()=>{
 const f=fixture();f.options.repository.listProducts=async()=>Array.from({length:501},(_,i)=>({...product,id:`p-${i}`}));
 const response=await handleStorefrontRequest(request('shops/test-shop'),{},f.options);assert.equal(response.status,503);
});
test('demo enquiry contact is explicitly configured data and never a default for another seller',()=>{
 const fixture={seller:{name:'Another seller',handle:'another'},products:[]};assert.equal(demoReadModel(fixture).shop.whatsappNumber,'');
 fixture.seller.whatsappNumber='919876543210';const model=demoReadModel(fixture);validateStorefront(model,{mode:'demo'});assert.equal(model.shop.whatsappNumber,'919876543210');
 fixture.seller.whatsappNumber='https://wa.me/not-a-number';assert.equal(demoReadModel(fixture).shop.whatsappNumber,'');
});

test('fictional dimensions are opt-in and confined to the public sample response', async()=>{
 const demoCatalogue={seller:{name:'Demo'},products:[{id:'dress',title:'A dress'}]};
 const demo=await (await handleStorefrontRequest(request('demo?measurements=example'),{},{demoCatalogue})).json();
 validateStorefront(demo,{mode:'demo'});
 const example=demo.products[0].exampleMeasurementsInches;
 assert.deepEqual(Object.keys(example).sort(),['blouseLength','bust','dupattaLength','hips','skirtLength','waist']);
 assert.ok(Object.values(example).every(n=>Number.isFinite(n)&&n>0));
 assert.equal(demoReadModel(demoCatalogue).products[0].exampleMeasurementsInches,undefined);
 const response=await handleStorefrontRequest(request('shops/test-shop?measurements=example'),{},fixture().options);
 const live=await response.json();
 assert.equal(live.products[0].exampleMeasurementsInches,undefined);
 live.products[0].exampleMeasurementsInches=example;
 assert.throws(()=>validateStorefront(live,{mode:'shop',slug:'test-shop'}));
});
