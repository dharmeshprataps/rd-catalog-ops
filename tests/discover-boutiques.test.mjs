import test from 'node:test';
import assert from 'node:assert/strict';
import {qualify, isLehengaBoutique} from '../scripts/discover-boutiques.mjs';
const p={handle:'testboutique',bio:'Mumbai bridal lehenga boutique. DM to order',links:[]};
test('requires locally corroborated social-only results for automatic eligibility',async()=>{
  for(const [result,prefix] of [[null,'hold'],[[],'hold'],[['https://instagram.com/unrelated/'],'review'],[['https://instagram.com/testboutique/','https://example.org'],'review'],[['https://instagram.com/testboutique/'],'eligible']])
    assert.ok((await qualify(p,async()=>result)).startsWith(prefix));
});
test('optional bio details, explicit opt-outs and website evidence',async()=>{
  const unused=()=>assert.fail('unexpected search');
  assert.match(await qualify({...p,bio:p.bio+' NO DM’S'},unused),/^exclude/);
  const search = async () => ['https://instagram.com/testboutique/'];
  assert.match(await qualify({...p,bio:'Mumbai bridal lehenga boutique'},search),/^eligible/);
  assert.match(await qualify({...p,bio:'Mumbai',postDescriptions:'Visit our bridal lehenga boutique'},search),/^eligible/);
  assert.match(await qualify({...p,multipleLinks:true},search),/^review/);
  assert.match(await qualify({...p,links:['https://testboutique.com']},search),/^exclude/);
});

test('the batch target counts only profiles with lehenga, retail and location evidence', () => {
  assert.ok(isLehengaBoutique(p.bio));
  for (const bio of ['Mumbai meme page', 'Delhi boutique', 'Jaipur lehenga inspiration', 'Bridal lehenga boutique']) {
    assert.equal(isLehengaBoutique(bio), false);
  }
});

test('all-boutique outreach accepts any website status and honors opt-outs', async () => {
  const noSearch = () => assert.fail('unexpected website check');
  for (const links of [[], ['https://testboutique.com']]) {
    assert.match(await qualify({...p, links}, noSearch, {allBoutiques:true}), /^eligible/);
  }
  assert.match(await qualify({...p,noDM:true}, noSearch, {allBoutiques:true}), /^exclude/);
});
