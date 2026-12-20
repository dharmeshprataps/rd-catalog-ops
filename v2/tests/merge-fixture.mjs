import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {png} from './media-fixtures.mjs';

export async function mergeFixture(env,email='merge@example.test'){
  const origin='https://catalogue.fixture.test';
  const api=(path,method='GET',data,cookie='')=>handleV2(new Request(origin+'/api/v2/'+path,{
    method,headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(data)
  }),env);
  const signup=await api('auth/signup','POST',{email,password:'Synthetic password 123'});
  assert.equal(signup.status,201,await signup.clone().text());
  const {shop,user}=await signup.json();
  const cookie=signup.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
  const call=(path,method,data)=>api('shops/'+shop.id+'/'+path,method,data,cookie);
  const json=async(response,status=200)=>{
    response=await response;
    assert.equal(response.status,status,await response.clone().text());
    return response.json();
  };
  const create=async(title,data={})=>(await json(call('products','POST',{title,...data}),201)).product;
  const get=async(id)=>(await json(call('products/'+id))).product;
  const preview=(keepId,duplicateId)=>call('product-merges/preview','POST',{keepId,duplicateId});
  const merge=command=>call('product-merges','POST',command);
  const plan=async(keepId,duplicateId)=>{
    const {preview:p}=await json(preview(keepId,duplicateId));
    return {p,command:{keepId,duplicateId,previewToken:p.previewToken,commandId:randomUUID()}};
  };
  const sql=(query,...values)=>env.DB.prepare(query).bind(...values);
  return {shop,user,env,api,cookie,call,json,create,get,preview,plan,merge,sql};
}

export async function verifyMergedGarment(f){
  const photo=colour=>putAsset(f.env,f.shop.id,{bytes:png({colour}),provenance:'seller_upload'});
  const front=await photo(14),back=await photo(29);
  const reel=id=>'https://www.instagram.com/reel/'+id+'/';
  const keep=await f.create('Seller chosen dress',{
    media:[{assetId:front.id,altText:'Chosen front'}],coverAssetId:front.id,
    reelUrls:[reel('Front')],fabric:'Silk',sizes:['M'],priceOnRequest:false,priceMinor:590000,
    measurements:{status:'confirmed',values:{waist:31}}
  });
  const duplicate=await f.create('Original duplicate title',{
    media:[{assetId:front.id,altText:'Other caption'},{assetId:back.id,altText:'Lacing on back'}],
    reelUrls:[reel('Front'),reel('Backs')],description:'Keep these original notes in Archived'
  });
  const third=await f.create('Different garment');
  const sourceId=randomUUID(),stamp=new Date().toISOString();
  const insertSource=(id,metadata,external)=>f.sql(`INSERT INTO v2_sources
    (id,shop_id,provider,external_id,canonical_url,metadata_json,created_at,updated_at)
    VALUES(?,?,'instagram',?,?,?,?,?)`,id,f.shop.id,external,reel(external),JSON.stringify(metadata),stamp,stamp).run();
  await insertSource(duplicate.id,{},'Backs');
  await insertSource(sourceId,{productLinksExplicit:true,productIds:[third.id,duplicate.id],other:'retained'},'Front');
  const collectionId=randomUUID();
  await f.sql('INSERT INTO v2_collections(id,shop_id,name,slug,created_at,updated_at) VALUES(?,?,?,?,?,?)',collectionId,f.shop.id,'Summer','summer',stamp,stamp).run();
  for(const [position,id] of [third.id,duplicate.id].entries())
    await f.sql('INSERT INTO v2_collection_products(collection_id,product_id,position) VALUES(?,?,?)',collectionId,id,position).run();
  await f.sql("UPDATE v2_themes SET config_json=json_set(config_json,'$.featuredProductIds',json(?)) WHERE shop_id=?",JSON.stringify([third.id,duplicate.id]),f.shop.id).run();
  const {p,command}=await f.plan(keep.id,duplicate.id);
  assert.deepEqual(p.gallery.map(a=>a.id),[front.id,back.id]);
  assert.deepEqual(p.sources.map(s=>s.id).sort(),[duplicate.id,sourceId].sort());
  assert.equal(p.collectionCount,1);
  assert.equal(p.featured,true);
  const applied=await f.json(f.merge(command));
  assert.equal(applied.replayed,false);
  const saved=await f.get(keep.id),archived=await f.get(duplicate.id);
  for(const key of ['title','coverAssetId','fabric','sizes','priceMinor','measurements','sortOrder','status'])
    assert.deepEqual(saved[key],keep[key],key);
  assert.deepEqual(saved.media.map(a=>[a.id,a.altText]),[[front.id,'Chosen front'],[back.id,'Lacing on back']]);
  assert.deepEqual(saved.reelUrls,[reel('Front'),reel('Backs')]);
  assert.equal(archived.status,'archived');
  for(const key of ['title','description','media','reelUrls','measurements'])assert.deepEqual(archived[key],duplicate[key],key);
  for(const [id,expected] of [[sourceId,[third.id,keep.id]],[duplicate.id,[keep.id]]]){
    const row=await f.sql('SELECT metadata_json FROM v2_sources WHERE id=?',id).first();
    const metadata=JSON.parse(row.metadata_json);
    assert.equal(metadata.productLinksExplicit,true);
    assert.deepEqual(metadata.productIds,expected);
    if(id===sourceId)assert.equal(metadata.other,'retained');
  }
  const members=await f.sql('SELECT product_id FROM v2_collection_products WHERE collection_id=? ORDER BY position',collectionId).all();
  assert.deepEqual(members.results.map(row=>row.product_id),[third.id,keep.id]);
  const theme=await f.sql('SELECT config_json FROM v2_themes WHERE shop_id=?',f.shop.id).first();
  assert.deepEqual(JSON.parse(theme.config_json).featuredProductIds,[third.id,keep.id]);
  assert.equal((await f.sql('SELECT count(*) n FROM v2_publications').first()).n,0);
  const edited=await f.json(f.call('products/'+keep.id,'PATCH',{expectedVersion:saved.version,title:'Later seller correction'}));
  assert.equal((await f.json(f.merge(command))).replayed,true);
  assert.deepEqual(await f.get(keep.id),edited.product);
  assert.equal((await f.merge({...command,duplicateId:third.id})).status,409);
  assert.equal((await f.sql("SELECT count(*) n FROM v2_events WHERE type='product_draft_merge'").first()).n,1);
}
