import test from 'node:test';
import {fixture} from './helpers.mjs';
import {mergeFixture} from './merge-fixture.mjs';
import {checkActivity} from './dress-activity-fixture.mjs';

test('seller dress activity uses the published titles, scopes the window, and ranks five observed dresses',async t=>{
 const {env}=await fixture(t);
 await checkActivity(await mergeFixture(env));
});
