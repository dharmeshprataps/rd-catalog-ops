import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { handlePlatformRequest } from '../platform/backend/service.mjs';
import { createD1Repository, createMemoryRepository } from '../platform/backend/repository.mjs';

const base='https://catalog.example';
const migrationsRoot=new URL('../platform/hosted/drizzle/',import.meta.url);
const migrations=(await Promise.all((await readdir(migrationsRoot)).filter(name=>name.endsWith('.sql')).sort().map(name=>readFile(new URL(name,migrationsRoot),'utf8')))).join('\n');
const intakeInput=(overrides={})=>({source:{kind:'instagram-reel',url:'https://instagram.com/reel/Abc123_/?utm_source=share'},draft:{title:'Intake garment',description:'Observed dress description',colour:'Pink',category:'Dress'},requestId:randomUUID(),...overrides});

async function fixture(t,mode='sql'){
  let db,DB,batchFailure;const queries=[],batches=[];
  if(mode==='sql'){
    db=new DatabaseSync(':memory:');db.exec(migrations);t.after(()=>db.close());
    DB={prepare(sql){let args=[];const execute=()=>db.prepare(sql).run(...args);const statement={bind(...values){args=values;return statement;},async first(){queries.push({sql,args});return db.prepare(sql).get(...args)||null;},async all(){queries.push({sql,args});return {results:db.prepare(sql).all(...args)};},async run(){queries.push({sql,args});return {meta:{changes:execute().changes}};},runSync(){queries.push({sql,args});return {meta:{changes:execute().changes}};}};return statement;},async batch(statements){batches.push(statements.length);db.exec('BEGIN IMMEDIATE');try{const results=statements.map((statement,index)=>{if(batchFailure===index)throw new Error('SELECT private SQL storage fault');return statement.runSync();});db.exec('COMMIT');return results;}catch(error){db.exec('ROLLBACK');throw error;}}};
  }
  const repository=mode==='sql'?createD1Repository(DB):createMemoryRepository();let storageAccesses=0;
  const env={DB,BUCKET:{async put(){storageAccesses++;throw new Error('Intake must not write media.');},async get(){storageAccesses++;throw new Error('Intake must not fetch media.');}}};
  const options={now:()=>new Date('2026-11-15T00:00:00Z'),...mode==='memory'?{repository}:{}};
  const request=(path,{method='GET',data,user='owner',email='same@example.com',origin=base,headers={},body}={})=>{
    if(user){headers['oai-authenticated-user-id']=user;if(email)headers['oai-authenticated-user-email']=email;}
    if(!['GET','HEAD'].includes(method)&&origin!==null)headers.origin=origin;
    if(data!==undefined){headers['content-type']='application/json';body=JSON.stringify(data);}
    return handlePlatformRequest(new Request(`${base}/api/platform/${path}`,{method,headers,body}),env,options);
  };
  const shop=async(user='owner',slug='test-shop')=>{const response=await request('shop',{method:'POST',user,data:{name:'Test shop',slug,whatsappNumber:'919876543210'}});assert.equal(response.status,201,await response.clone().text());return(await response.json()).shop;};
  await shop();
  const submit=(data=intakeInput(),options={})=>request('intake',{method:'POST',data,...options});
  const created=async(data=intakeInput(),options={})=>{const response=await submit(data,options);assert.equal(response.status,201,await response.clone().text());return response.json();};
  const counts=()=>({products:Number(db.prepare('SELECT COUNT(*) AS count FROM products').get().count),sources:Number(db.prepare('SELECT COUNT(*) AS count FROM catalog_sources').get().count),requests:Number(db.prepare('SELECT COUNT(*) AS count FROM catalog_intake_requests').get().count)});
  const seedProducts=async(count)=>{const ownerShop=await repository.getShopByOwner('owner');const insert=db.prepare('INSERT INTO products(id,shop_id,created_at,updated_at) VALUES(?,?,?,?)');for(let index=0;index<count;index++)insert.run(randomUUID(),ownerShop.id,'2026-11-15','2026-11-15');};
  return {db,DB,repository,env,options,queries,batches,request,shop,submit,created,counts,seedProducts,get storageAccesses(){return storageAccesses;},setBatchFailure(index){batchFailure=index;}};
}

for(const mode of ['sql','memory']){
  test(`${mode}: Instagram intake creates only a private unconfirmed canonical product and a provenance receipt`,async(t)=>{
    const f=await fixture(t,mode),input=intakeInput();const result=await f.created(input);
    assert.equal(result.created,true);assert.equal(result.intake.sourceKind,'instagram-reel');assert.equal(result.intake.sourceUrl,'https://www.instagram.com/reel/Abc123_/');assert.equal(result.intake.unitKey,'post');assert.equal(result.intake.status,'needs-review');assert.equal(result.intake.productId,result.product.id);
    assert.equal(result.product.title,input.draft.title);assert.equal(result.product.reelUrl,result.intake.sourceUrl);assert.equal(result.product.status,'draft');assert.equal(result.product.factsConfirmed,false);assert.equal(result.product.version,1);
    for(const key of ['price','sizes','fabric','work','availability'])assert.equal(result.product[key],'');assert.equal(result.product.photoMedia,null);assert.equal(result.product.videoMedia,null);
    assert.deepEqual((await(await f.request('shop/test-shop',{user:null})).json()).products,[]);assert.equal(f.storageAccesses,0);
    const list=await(await f.request('intake')).json();assert.deepEqual(list.intakes,[result.intake]);
    for(const key of ['shop_id','owner_user_id','request_id','payload_hash','source_key'])assert.equal(Object.hasOwn(list.intakes[0],key),false);
    if(mode==='sql'){assert.deepEqual(f.counts(),{products:1,sources:1,requests:1});assert.deepEqual(f.batches,[3]);}
  });

  test(`${mode}: canonical and request replays return the current manually edited product without overwriting or publishing`,async(t)=>{
    const f=await fixture(t,mode),input=intakeInput(),first=await f.created(input);
    const update=await f.request(`products/${first.product.id}`,{method:'PATCH',data:{version:1,title:'Seller corrected title',description:'Seller corrected details',price:'2499',sizes:['M','L'],fabric:'Cotton',work:'Printed',availability:'In stock',factsConfirmed:true,status:'published'}});assert.equal(update.status,200);
    const edited=(await update.json()).product;
    const same=await f.submit({...input,source:{kind:'instagram-reel',url:'https://www.instagram.com/reel/Abc123_/?different=tracking#fragment'}});assert.equal(same.status,200);const replay=await same.json();assert.equal(replay.created,false);assert.deepEqual(replay.product,edited);assert.deepEqual(replay.intake,first.intake);
    const aliasId=randomUUID(),aliasInput={...input,requestId:aliasId,draft:{title:'A new intake caption must not overwrite seller corrections'}};
    const sourceReplay=await f.submit(aliasInput);assert.equal(sourceReplay.status,200);assert.deepEqual((await sourceReplay.json()).product,edited);
    assert.equal((await f.submit({...aliasInput,draft:{title:'Changed replay payload'}})).status,409);
    assert.equal((await f.submit({...aliasInput,source:{kind:'instagram-reel',url:'https://www.instagram.com/reel/Other123/'}})).status,409);
    assert.equal((await f.submit({...input,draft:{...input.draft,title:'Changed original request payload'}})).status,409);
    assert.equal((await(await f.request('products')).json()).products.length,1);
    assert.equal((await(await f.request('shop/test-shop',{user:null})).json()).products[0].title,edited.title);
    if(mode==='sql')assert.deepEqual(f.counts(),{products:1,sources:1,requests:2});
  });

  test(`${mode}: unit keys preserve distinct outfits from one Reel while post aliases stay idempotent`,async(t)=>{
    const f=await fixture(t,mode),source={kind:'instagram-reel',url:'https://instagram.com/reel/Abc123_/'};
    const one=await f.created(intakeInput({source:{...source,unitKey:'outfit:a_1'}}));
    const two=await f.created(intakeInput({source:{...source,unitKey:'outfit:b-2'}}));
    assert.notEqual(one.product.id,two.product.id);assert.equal(one.intake.unitKey,'outfit:a_1');assert.equal(two.intake.unitKey,'outfit:b-2');
    const replay=await f.submit(intakeInput({source:{kind:'instagram-reel',url:'https://instagram.com/p/Abc123_/?igsh=test',unitKey:'outfit:a_1'},draft:{title:'Keep the current first outfit'}}));assert.equal(replay.status,200);assert.equal((await replay.json()).product.id,one.product.id);
    const normal=await f.created(intakeInput({source}));
    const explicitDefault=await f.submit(intakeInput({source:{...source,unitKey:'post'}}));assert.equal(explicitDefault.status,200);assert.equal((await explicitDefault.json()).product.id,normal.product.id);
    if(mode==='sql')assert.deepEqual(f.counts(),{products:3,sources:3,requests:5});
  });

  test(`${mode}: stable owner IDs isolate source/request identities and intake listing`,async(t)=>{
    const f=await fixture(t,mode);await f.shop('second-owner','second-shop');const input=intakeInput(),one=await f.created(input),two=await f.created(input,{user:'second-owner'});
    assert.notEqual(one.product.id,two.product.id);assert.notEqual(one.intake.id,two.intake.id);
    assert.deepEqual((await(await f.request('intake')).json()).intakes,[one.intake]);assert.deepEqual((await(await f.request('intake',{user:'second-owner'})).json()).intakes,[two.intake]);
    assert.equal((await f.request(`products/${one.product.id}`,{method:'PATCH',user:'second-owner',data:{version:1,title:'Cross-owner write'}})).status,404);
    assert.equal((await f.request('intake',{user:'new-id-with-same-email'})).status,404);
    assert.equal((await f.request('intake',{user:null})).status,401);assert.equal((await f.submit(input,{user:null})).status,401);
  });
}

test('intake enforces same-origin JSON, source-only provenance and bounded plain facts; layout/ownership/publish injections are rejected',async(t)=>{
  const f=await fixture(t);
  for(const origin of [null,'https://evil.example','null'])assert.equal((await f.submit(intakeInput(),{origin})).status,403);
  assert.equal((await f.submit(intakeInput(),{headers:{'sec-fetch-site':'cross-site'}})).status,403);
  assert.equal((await f.request('intake',{method:'POST',body:'{}',headers:{'content-type':'text/plain'}})).status,415);
  const invalids=[
    intakeInput({html:'<main>arbitrary website</main>'}),intakeInput({layout:{template:'custom'}}),intakeInput({shopId:randomUUID()}),intakeInput({ownerUserId:'second-owner'}),intakeInput({requestId:'bad'}),intakeInput({source:null}),intakeInput({draft:null}),
    ...['html','layout','status','price','factsConfirmed','photoMediaId','reelUrl','shop_id','id','version'].map(key=>intakeInput({draft:{[key]:key==='factsConfirmed'?true:'not allowed'}})),
    ...['productId','sourceKey','shopId','ownerUserId','requestId','status'].map(key=>intakeInput({source:{kind:'instagram-reel',url:'https://instagram.com/reel/Abc123_/',[key]:'injection'}})),
    ...['http://instagram.com/reel/Abc123_/','https://evil.example/reel/Abc123_/','https://instagram.com/profile/','https://instagram.com/reel/../../secret',''].map(url=>intakeInput({source:{kind:'instagram-reel',url}})),
    ...['../outfit','has spaces','x'.repeat(161),''].map(unitKey=>intakeInput({source:{kind:'instagram-reel',url:'https://instagram.com/reel/Abc123_/',unitKey}})),
    intakeInput({source:{kind:'website',url:'https://instagram.com/reel/Abc123_/'}}),intakeInput({draft:{title:'<script>alert(1)</script>'}}),intakeInput({draft:{description:'x'.repeat(2001)}}),intakeInput({draft:{colour:{value:'pink'}}}),
  ];
  for(const data of invalids){const response=await f.submit(data);assert.equal(response.status,400,`${JSON.stringify(data).slice(0,200)}: ${await response.clone().text()}`);}
  assert.equal((await f.submit(intakeInput({draft:{description:'x'.repeat(17000)}}))).status,413);
  assert.deepEqual(f.counts(),{products:0,sources:0,requests:0});assert.equal(f.storageAccesses,0);
});

test('concurrent canonical and request replays atomically create one source/product without orphan drafts',async(t)=>{
  const f=await fixture(t),first=intakeInput(),second=intakeInput();
  const responses=await Promise.all([f.submit(first),f.submit(second)]);assert.deepEqual(responses.map(response=>response.status).sort(),[200,201]);
  const results=await Promise.all(responses.map(response=>response.json()));assert.equal(results[0].product.id,results[1].product.id);assert.deepEqual(f.counts(),{products:1,sources:1,requests:2});
  const requestId=randomUUID(),differentUrl={kind:'instagram-reel',url:'https://instagram.com/reel/Other123/'};
  const conflicting=await Promise.all([f.submit(intakeInput({requestId,source:differentUrl})),f.submit(intakeInput({requestId,source:{kind:'instagram-reel',url:'https://instagram.com/reel/Third123/'}}))]);
  assert.deepEqual(conflicting.map(response=>response.status).sort(),[201,409]);assert.deepEqual(f.counts(),{products:2,sources:2,requests:3});
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM products p LEFT JOIN catalog_sources s ON s.product_id=p.id WHERE s.id IS NULL').get().count,0);
});

test('a transaction failure rolls back product, source and request receipt together and returns a private error',async(t)=>{
  const f=await fixture(t),input=intakeInput();f.setBatchFailure(2);
  const response=await f.submit(input);assert.equal(response.status,503);assert.equal((await response.text()).includes('SELECT'),false);assert.deepEqual(f.counts(),{products:0,sources:0,requests:0});
  f.setBatchFailure(undefined);await f.created(input);assert.deepEqual(f.counts(),{products:1,sources:1,requests:1});
});

test('manual and intake writes share one product quota; canonical replays still succeed at the limit',async(t)=>{
  const f=await fixture(t),input=intakeInput(),first=await f.created(input);await f.seedProducts(499);
  assert.equal((await f.submit(intakeInput({source:{kind:'instagram-reel',url:'https://instagram.com/reel/Other123/'}}))).status,409);
  assert.equal((await f.request('products',{method:'POST',data:{title:'Manual over quota'}})).status,409);
  const replay=await f.submit({...input,requestId:randomUUID()});assert.equal(replay.status,200);assert.equal((await replay.json()).product.id,first.product.id);assert.deepEqual(f.counts(),{products:500,sources:1,requests:2});
});

test('the final product slot is atomic across competing intake sources',async(t)=>{
  const f=await fixture(t);await f.seedProducts(499);
  const responses=await Promise.all([f.submit(intakeInput()),f.submit(intakeInput({source:{kind:'instagram-reel',url:'https://instagram.com/reel/Other123/'}}))]);assert.deepEqual(responses.map(response=>response.status).sort(),[201,409]);assert.deepEqual(f.counts(),{products:500,sources:1,requests:1});
});

test('bounded intake alias receipts reject additional aliases while exact request retries remain safe',async(t)=>{
  const f=await fixture(t),input=intakeInput(),first=await f.created(input);const ownerShop=await f.repository.getShopByOwner('owner');
  const insert=f.db.prepare('INSERT INTO catalog_intake_requests(shop_id,request_id,payload_hash,source_id,created_at) VALUES(?,?,?,?,?)');
  for(let index=0;index<4999;index++)insert.run(ownerShop.id,randomUUID(),'seed-hash',first.intake.id,'2026-11-15');
  assert.equal((await f.submit({...input,requestId:randomUUID()})).status,429);
  assert.equal((await f.submit(intakeInput({source:{kind:'instagram-reel',url:'https://instagram.com/reel/Other123/'}}))).status,429);
  const exact=await f.submit(input);assert.equal(exact.status,200);assert.equal((await exact.json()).product.id,first.product.id);assert.deepEqual(f.counts(),{products:1,sources:1,requests:5000});
});
