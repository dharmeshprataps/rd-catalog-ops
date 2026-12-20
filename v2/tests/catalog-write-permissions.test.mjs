import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';

async function setup(t) {
  const f = await fixture(t);
  f.setTime(Date.now());
  const registration = await f.signup();
  const {shop, user} = await registration.json();
  const cookie = f.cookies(registration);
  const call = (path, method='GET', data) => handleV2(
    f.request('shops/'+shop.id+(path ? '/'+path : ''), {cookie,method,data}), f.env
  );
  const setRole = role => f.db.prepare('UPDATE v2_memberships SET role=? WHERE account_id=? AND shop_id=?').run(role,user.id,shop.id);
  const state = () => Object.fromEntries([
    'v2_shops','v2_products','v2_product_media','v2_product_measurements','v2_themes',
    'v2_collections','v2_collection_products','v2_publications','v2_events'
  ].map(table => [table,f.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()]));
  return {...f, shop, user, call, setRole, state};
}

test('viewers can read but receive a permission error before catalogue mutation validation', async t => {
  const f = await setup(t);
  f.setRole('editor');
  const created = await f.call('products','POST',{title:'Saved dress'});
  assert.equal(created.status,201);
  const {product} = await created.json();
  const collectionResponse = await f.call('collections','POST',{name:'Occasion',slug:'occasion',productIds:[product.id]});
  assert.equal(collectionResponse.status,201);
  const {collection} = await collectionResponse.json();
  f.setRole('viewer');
  const before = f.state();
  for (const [method,path,data] of [
    ['POST','products',{title:'Second dress'}], ['PATCH','products/'+product.id,{expectedVersion:1,title:'Different dress'}],
    ['PATCH','',{name:'Incomplete settings'}], ['PATCH','theme',{}], ['POST','collections',{}],
    ['PATCH','collections/'+collection.id,{}], ['DELETE','collections/'+collection.id,{expectedVersion:1}],
    ['POST','publish',{}], ['POST','publications/rollback',{}]
  ]) {
    const response = await f.call(path,method,data);
    assert.equal(response.status,403,method+' '+path);
    assert.equal((await response.json()).error.code,'shop_edit_forbidden');
  }
  assert.equal((await f.call('products/'+product.id)).status,200);
  assert.equal((await f.call('unknown','POST',{})).status,404);
  assert.deepEqual(f.state(),before);
});

test('an editor demoted while saving receives a permission error and the transaction writes nothing', async t => {
  const f = await setup(t);
  f.setRole('editor');
  const before = f.state();
  const batch = f.DB.batch.bind(f.DB);
  let demoted = false;
  f.DB.batch = statements => {
    f.setRole('viewer');
    demoted = true;
    return batch(statements);
  };
  const denied = await f.call('products','POST',{title:'Interrupted save'});
  assert.equal(demoted,true);
  assert.equal(denied.status,403);
  assert.equal((await denied.json()).error.code,'shop_edit_forbidden');
  assert.deepEqual(f.state(),before);
});
