import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {dressActivity} from '../server/dress-activity.mjs';
import {mergeFixture} from './merge-fixture.mjs';

export async function checkActivity(f) {
 const now=Date.now(),day=86400000;
 const time=ms=>new Date(ms).toISOString();
 const report=()=>dressActivity(f.env,f.shop.id,f.user.id,now);
 assert.deepEqual((await report()).topDresses,[]);
 const ids=Array.from({length:7},()=>randomUUID()).sort();
 const titles=ids.map((id,i)=>({id,title:'Published '+i}));
 async function publication(revision,products) {
  const id=randomUUID();
  await f.sql('INSERT INTO v2_publications(id,shop_id,revision,snapshot_json,content_hash,published_by,created_at) VALUES(?,?,?,?,?,?,?)',
    id,f.shop.id,revision,JSON.stringify({products}),id,f.user.id,time(now)).run();
  return id;
 }
 const old=await publication(1,titles);
 const current=await publication(2,titles.slice(1).map(p=>({...p,title:'New '+p.title})));
 await f.sql('UPDATE v2_shops SET published_revision_id=? WHERE id=?',current,f.shop.id).run();
 const event=async(type,idx,ms=now)=>f.sql('INSERT INTO v2_metric_events VALUES(?,?,?,?,?,?,?)',
  randomUUID(),f.shop.id,ids[idx],old,type,'private-session',time(ms)).run();
 for(let i=0;i<6;i++)await event('product_view',i);
 await event('whatsapp_click',0,now-30*day);
 await event('reel_play',0);
 await event('whatsapp_click',1,now-30*day-1);
 await event('whatsapp_click',1,now+1);
 await event('page_view',6);
 const data=await report();
 assert.deepEqual(data.summary,{visits:1,productOpens:6,reelPlays:1,whatsappTaps:1});
 assert.deepEqual(data.topDresses.map(r=>r.productId),ids.slice(0,5));
 assert.deepEqual(data.topDresses[0],{productId:ids[0],title:'Published 0',published:false,productOpens:1,whatsappTaps:1,reelPlays:1});
 assert.deepEqual(data.topDresses[1],{productId:ids[1],title:'New Published 1',published:true,productOpens:1,whatsappTaps:0,reelPlays:0});
 // Damaged labels must not erase valid activity or turn an unknown status into a removal.
 await f.sql('UPDATE v2_publications SET snapshot_json=? WHERE id=?','bad json',current).run();
 const damaged=await report();
 assert.deepEqual(damaged.summary,data.summary);
 assert.equal(damaged.topDresses[0].published,null);
 assert.equal(damaged.topDresses[0].title,'Published 0');
 await f.sql('UPDATE v2_publications SET snapshot_json=? WHERE id=?',
   JSON.stringify({products:['invalid',{id:ids[0],title:{broken:true}}]}),old).run();
 const noTitle=await report();
 assert.equal(noTitle.topDresses[0].title,'Dress title unavailable');
 assert.equal(noTitle.topDresses[0].published,null);
 await f.sql('UPDATE v2_publications SET snapshot_json=? WHERE id=?',
   JSON.stringify({products:[titles[0],titles[0],titles[0],...titles.slice(1)]}),current).run();
 const duplicateLabel=await report();
 assert.deepEqual(duplicateLabel.topDresses.map(p=>p.productId),ids.slice(0,5));
 const other=await mergeFixture(f.env,'other-shop@example.test');
 assert.deepEqual((await other.json(other.call('insights'))).topDresses,[]);
 assert.equal((await other.api('shops/'+f.shop.id+'/insights','GET',undefined,other.cookie)).status,404);
 await f.sql("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?",f.shop.id,f.user.id).run();
 assert.equal((await f.call('insights')).status,200);
}
