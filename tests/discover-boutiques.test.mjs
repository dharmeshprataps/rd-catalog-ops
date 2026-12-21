import test from 'node:test';
import assert from 'node:assert/strict';
import {qualify, isLehengaBoutique} from '../scripts/discover-boutiques.mjs';
const p={handle:'testboutique',bio:'Mumbai bridal lehenga boutique. DM to order',links:[]};
test('requires locally corroborated social-only results for automatic eligibility',async()=>{
  for(const [result,prefix] of [[null,'hold'],[[],'hold'],[['https://instagram.com/unrelated/'],'review'],[['https://instagram.com/testboutique/','https://example.org'],'review'],[['https://instagram.com/testboutique/'],'eligible']])
    assert.ok((await qualify(p,async()=>result)).startsWith(prefix));
});
test('no-DM and unresolved bio links stop before search',async()=>{
  const unused=()=>assert.fail('unexpected search');
  assert.match(await qualify({...p,bio:p.bio+' NO DM’S'},unused),/^exclude/);
  assert.match(await qualify({...p,multipleLinks:true},unused),/^review/);
  assert.match(await qualify({...p,links:['https://linktr.ee/shop']},unused),/^review/);
});

test('the batch target counts only profiles with lehenga, retail and location evidence', () => {
  assert.ok(isLehengaBoutique(p.bio));
  for (const bio of ['Mumbai meme page', 'Delhi boutique', 'Jaipur lehenga inspiration', 'Bridal lehenga boutique']) {
    assert.equal(isLehengaBoutique(bio), false);
  }
});
