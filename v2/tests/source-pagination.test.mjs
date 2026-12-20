import test from 'node:test';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {randomUUID} from 'node:crypto';
import {fixture} from './helpers.mjs';
import {handleV2} from '../server/app.mjs';
import {putAsset} from '../server/media.mjs';
import {png,mp4} from './media-fixtures.mjs';

const tiedDate='2026-12-20T10:00:00.000Z';
const sourceId=(index,prefix='10000000')=>`${prefix}-0000-4000-8000-${String(index*10).padStart(12,'0')}`;
const cursorFor=(shopId,row)=>Buffer.from(JSON.stringify({v:1,shopId,createdAt:row.created_at,id:row.id})).toString('base64url');
async function setup(t){
 const f=await fixture(t);f.setTime(Date.now());
 const registered=await f.signup(),cookie=f.cookies(registered),identity=await registered.json();
 const api=(path,options={})=>handleV2(f.request(path,options),f.env);
 const call=(tail,options={})=>api(`shops/${identity.shop.id}/${tail}`,{cookie,...options});
 const source=async(index,{shopId=identity.shop.id,prefix='10000000',id=sourceId(index,prefix),createdAt=tiedDate,media=true,linked=true}={})=>{
  const externalId='PagePost'+id.replaceAll('-',''),url=`https://www.instagram.com/reel/${externalId}/`;
  f.db.prepare("INSERT INTO v2_sources(id,shop_id,provider,external_id,canonical_url,caption,status,metadata_json,version,created_at,updated_at) VALUES(?,?,'instagram',?, ?,?,'captured','{}',1,?,?)")
   .run(id,shopId,externalId,url,'Saved original caption '+index,createdAt,createdAt);
  let asset;
  if(media){
   asset=await putAsset(f.env,shopId,{bytes:png({colour:index%200}),provenance:'instagram_original',sourcePostId:id});
   f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,0)').run(id,asset.id);
  }
  if(linked&&index%4===0)f.db.prepare('INSERT INTO v2_products(id,shop_id,title,created_at,updated_at) VALUES(?,?,?,?,?)').run(id,shopId,'Saved linked dress '+index,createdAt,createdAt);
  return{id,url,asset,index};
 };
 const seed=async(count,options={})=>{const rows=[];for(let index=0;index<count;index++)rows.push(await source(index,options));return rows;};
 const page=async(cursor,{limit=25,...options}={})=>{
  const response=await call('sources?limit='+limit+(cursor?'&cursor='+encodeURIComponent(cursor):''),options);
  assert.equal(response.status,200,await response.clone().text());return response.json();
 };
 const row=id=>f.db.prepare('SELECT * FROM v2_sources WHERE id=?').get(id);
 const state=()=>Object.fromEntries(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all().map(({name})=>[name,f.db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
 return{...f,...identity,cookie,api,call,source,seed,page,row,state};
}

test('137 tied-date saved posts are reachable once in stable oldest-first pages, with accurate shop totals and legacy parity',async t=>{
 const f=await setup(t),rows=await f.seed(137),before=f.state(),visited=[],urls=[];
 let cursor=null;
 do{
  const result=await f.page(cursor);urls.push(cursor);
  assert.equal(result.summary.scope,'page');assert.equal(result.summary.totalCaptured,137);
  assert.deepEqual({...result.summary,scope:undefined,totalCaptured:undefined},{captured:result.sources.length,usable:result.sources.length,photos:result.sources.length,videos:0,scope:undefined,totalCaptured:undefined});
  assert.equal(result.sources.length,result.pageInfo.hasMore?25:12);
  assert.deepEqual(await f.page(cursor),result,'Refreshing a cursor returns the same page and token.');
  visited.push(...result.sources.map(source=>source.id));
  assert.equal(typeof result.pageInfo.hasMore,'boolean');
  assert.equal(result.pageInfo.hasMore,Boolean(result.pageInfo.nextCursor));
  cursor=result.pageInfo.nextCursor;
 }while(cursor);
 assert.deepEqual(visited,rows.map(row=>row.id));assert.equal(new Set(visited).size,137);
 assert.deepEqual((await f.page(urls[3])).sources.map(source=>source.id),rows.slice(75,100).map(row=>row.id));
 const legacy=(await(await f.call('sources')).json()),first100=await f.page(null,{limit:100});
 assert.equal(legacy.sources.length,100);assert.equal(Object.hasOwn(legacy,'pageInfo'),false);
 assert.deepEqual(Object.keys(legacy.summary),['captured','usable','photos','videos']);
 assert.deepEqual(first100.sources,legacy.sources);
 assert.deepEqual(legacy.summary,{captured:100,usable:100,photos:100,videos:0});
 assert.deepEqual((await(await f.call('sources?unrelated=legacy')).json()),legacy);
 assert.deepEqual(f.state(),before);
});

test('new tied-date and later inserts cannot shift an existing seek boundary or duplicate already loaded posts',async t=>{
 const f=await setup(t),rows=await f.seed(110,{media:false}),first=await f.page(),cursor=first.pageInfo.nextCursor;
 const insertedAfter=await f.source(1000,{id:'10000000-0000-4000-8000-000000000245',media:false,linked:false});
 const insertedLast=await f.source(1001,{createdAt:'2026-12-21T10:00:00.000Z',media:false,linked:false});
 const insertedBefore=await f.source(1002,{id:'00000000-0000-4000-8000-000000000001',media:false,linked:false});
 const visited=[...first.sources.map(source=>source.id)];let next=cursor;
 while(next){const page=await f.page(next);assert.equal(page.summary.totalCaptured,113);visited.push(...page.sources.map(source=>source.id));next=page.pageInfo.nextCursor;}
 assert.equal(new Set(visited).size,112);
 assert.equal(visited.length,112);
 assert.deepEqual(new Set(visited),new Set([...rows.map(row=>row.id),insertedAfter.id,insertedLast.id]));
 assert.equal(visited.includes(insertedBefore.id),false,'An insertion before the cursor is shown on explicit first-page refresh.');
 assert.equal((await f.page()).sources[0].id,insertedBefore.id);
 assert.equal((await f.page(cursor)).sources[0].id,insertedAfter.id);
});

test('late-page correction and version edits preserve the cursor because only the ordering tuple anchors it',async t=>{
 const f=await setup(t);await f.seed(130);
 let cursor=null;
 for(let page=0;page<4;page++)cursor=(await f.page(cursor)).pageInfo.nextCursor;
 const later=await f.page(cursor),source=later.sources.find(source=>source.id===sourceId(104));
 assert.ok(source);assert.deepEqual(source.productIds,[source.id]);
 const created=await f.call('products',{method:'POST',data:{title:'Seller-chosen replacement'}}),target=(await created.json()).product;
 const correction=await f.call(`sources/${source.id}/correct`,{method:'POST',data:{fromProductId:source.id,toProductId:target.id,expectedSourceVersion:source.version}});
 assert.equal(correction.status,200,await correction.clone().text());
 const refreshed=await f.page(cursor),updated=refreshed.sources.find(row=>row.id===source.id);
 assert.equal(updated.version,source.version+1);assert.deepEqual(updated.productIds,[target.id]);assert.equal(updated.products[0].title,target.title);
 assert.deepEqual(refreshed.sources.map(row=>row.id),later.sources.map(row=>row.id));
 const first=await f.page(),anchor=first.sources.at(-1),savedCursor=first.pageInfo.nextCursor;
 f.db.prepare('UPDATE v2_sources SET version=version+1,updated_at=? WHERE id=?').run('2026-12-21T00:00:00.000Z',anchor.id);
 assert.equal((await f.page(savedCursor)).sources[0].id,sourceId(25));
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n,0);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_publications').get().n,0);
});

test('empty/end pages are explicit and default to 25 on cursor-only requests',async t=>{
 const f=await setup(t),before=f.state();
 assert.deepEqual(await f.page(),{sources:[],summary:{captured:0,usable:0,photos:0,videos:0,scope:'page',totalCaptured:0},pageInfo:{nextCursor:null,hasMore:false}});
 assert.deepEqual(f.state(),before);
 const rows=await f.seed(60,{media:false}),first=await f.page(),cursor=first.pageInfo.nextCursor;
 const defaulted=await(await f.call('sources?cursor='+cursor)).json();assert.equal(defaulted.sources.length,25);assert.equal(defaulted.sources[0].id,rows[25].id);
 const end=await f.page(cursorFor(f.shop.id,f.row(rows.at(-1).id)));
 assert.deepEqual(end,{sources:[],summary:{captured:0,usable:0,photos:0,videos:0,scope:'page',totalCaptured:60},pageInfo:{nextCursor:null,hasMore:false}});
});

test('malformed limits/cursors and foreign cursors fail without leaking metadata or creating import work',async t=>{
 const f=await setup(t);await f.seed(30,{media:false});const first=await f.page(),valid=first.pageInfo.nextCursor,decoded=JSON.parse(Buffer.from(valid,'base64url').toString('utf8'));
 const malformed=['','%','abc',valid+'=',Buffer.from('[]').toString('base64url'),...[
  {...decoded,v:2},{...decoded,extra:true},{...decoded,id:'bad-id'},{...decoded,createdAt:null},{...decoded,createdAt:'bad\nvalue'},{...decoded,shopId:randomUUID()},
 ].map(value=>Buffer.from(JSON.stringify(value)).toString('base64url'))];
 const before=f.state();
 for(const cursor of malformed){const response=await f.call('sources?limit=25&cursor='+encodeURIComponent(cursor));assert.equal(response.status,400);assert.equal((await response.json()).error.code,'invalid_source_cursor');}
 for(const query of ['limit=0','limit=-1','limit=01','limit=101','limit=1.5','limit=','limit=25&limit=25','limit=25&cursor='+valid+'&cursor='+valid]){
  const response=await f.call('sources?'+query);assert.equal(response.status,400);assert.equal((await response.json()).error.code,'invalid_source_pagination');
 }
 assert.deepEqual(f.state(),before);
 const registered=await f.signup('foreign-page@example.test'),otherCookie=f.cookies(registered),other=await registered.json();
 await f.seed(2,{shopId:other.shop.id,prefix:'20000000',media:false});
 const foreign=await f.api(`shops/${other.shop.id}/sources?limit=25&cursor=${valid}`,{cookie:otherCookie});
 assert.equal(foreign.status,400);assert.equal((await foreign.json()).error.code,'invalid_source_cursor');
 assert.equal((await f.call('sources?limit=25&cursor='+valid,{cookie:otherCookie})).status,404);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM v2_jobs').get().n,0);
});

test('deleted or moved cursor anchors report stale, while source captions and versions do not invalidate them',async t=>{
 const f=await setup(t);await f.seed(40,{media:false});const first=await f.page(),cursor=first.pageInfo.nextCursor,anchor=first.sources.at(-1),original=f.row(anchor.id);
 f.db.prepare("UPDATE v2_sources SET caption='Updated caption',version=version+1 WHERE id=?").run(anchor.id);
 assert.equal((await f.page(cursor)).sources[0].id,sourceId(25));
 f.db.prepare('UPDATE v2_sources SET created_at=? WHERE id=?').run('2026-12-22T00:00:00.000Z',anchor.id);
 let stale=await f.call('sources?limit=25&cursor='+cursor);assert.equal(stale.status,409);assert.equal((await stale.json()).error.code,'source_cursor_stale');
 f.db.prepare('UPDATE v2_sources SET created_at=? WHERE id=?').run(original.created_at,anchor.id);
 f.db.prepare('DELETE FROM v2_sources WHERE id=?').run(anchor.id);
 stale=await f.call('sources?limit=25&cursor='+cursor);assert.equal(stale.status,409);assert.equal((await stale.json()).error.code,'source_cursor_stale');
});

test('page media/linked products are batched only for returned IDs, including legacy parity, ready-only media and foreign-edge exclusion',async t=>{
 const f=await setup(t),rows=await f.seed(150),other=await(await f.signup('page-edges@example.test')).json(),foreign=await f.source(0,{shopId:other.shop.id,prefix:'20000000'});
 f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,1)').run(rows[0].id,foreign.asset.id);
 const video=await putAsset(f.env,f.shop.id,{bytes:mp4()}),prepare=f.DB.prepare,reads=[];
 f.db.prepare('INSERT INTO v2_source_assets(source_id,asset_id,position) VALUES(?,?,1)').run(rows[0].id,video.id);
 f.DB.prepare=sql=>{
  const record={sql,values:[],rows:0};reads.push(record);const statement=prepare(sql),bind=statement.bind,all=statement.all;
  statement.bind=(...values)=>{record.values=values;return bind(...values);};
  statement.all=async()=>{const result=await all();record.rows=result.results.length;return result;};
  return statement;
 };
 let page=await f.page();assert.equal(reads.length,7);
 let mediaRead=reads.find(record=>record.sql.startsWith('SELECT a.*,s.source_id'));
 assert.equal(mediaRead.rows,25);assert.deepEqual(JSON.parse(mediaRead.values[1]),rows.slice(0,25).map(source=>source.id));
 assert.equal(page.sources[0].videos.length,0);assert.equal(JSON.stringify(page).includes(foreign.asset.id),false);
 const productRead=reads.find(record=>record.sql.startsWith('SELECT id,title,status FROM v2_products'));
 assert.equal(JSON.parse(productRead.values[1]).length,25);
 assert.ok(page.sources.every(source=>source.photos.length===1));
 reads.length=0;
 const legacy=(await(await f.call('sources')).json());mediaRead=reads.find(record=>record.sql.startsWith('SELECT a.*,s.source_id'));
 assert.equal(mediaRead.rows,100);assert.equal(JSON.parse(mediaRead.values[1]).length,100);
 assert.deepEqual((await f.page(null,{limit:100})).sources,legacy.sources);
 f.db.prepare("UPDATE v2_assets SET validation_status='ready' WHERE id=?").run(video.id);
 page=await f.page();assert.equal(page.sources[0].videos[0].id,video.id);assert.equal(page.summary.videos,1);
});

test('viewers can page saved posts; foreign, anonymous and revoked memberships cannot read source details',async t=>{
 const f=await setup(t);await f.seed(30);const registered=await f.signup('page-viewer@example.test'),viewerCookie=f.cookies(registered),viewer=await registered.json();
 assert.equal((await f.api(`shops/${f.shop.id}/sources?limit=25`)).status,401);
 assert.equal((await f.call('sources?limit=25',{cookie:viewerCookie})).status,404);
 f.db.prepare("INSERT INTO v2_memberships(shop_id,account_id,role,created_at) VALUES(?,?,'viewer',?)").run(f.shop.id,viewer.user.id,new Date().toISOString());
 const before=f.state(),first=await f.page(null,{cookie:viewerCookie});assert.equal(first.sources.length,25);assert.deepEqual(f.state(),before);
 f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id,viewer.user.id);
 assert.equal((await f.call('sources?limit=25&cursor='+first.pageInfo.nextCursor,{cookie:viewerCookie})).status,404);
 const prepare=f.DB.prepare;let revoked=false;
 f.DB.prepare=sql=>{const statement=prepare(sql);if(sql.startsWith('SELECT a.*,s.source_id')){const all=statement.all;statement.all=async()=>{revoked=true;f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(f.shop.id,f.user.id);return all();};}return statement;};
 const denied=await f.call('sources?limit=25');assert.equal(revoked,true);assert.equal(denied.status,404);assert.equal((await denied.text()).includes('Saved original caption'),false);
});

test('unlinked filter uses the whole shop and matches the established source relationships',async t=>{
 const f=await setup(t), rows=await f.seed(122,{media:false});
 const other=await(await f.signup('another-filter-shop@example.test')).json();
 const foreign=await f.source(0,{shopId:other.shop.id,prefix:'20000000',media:false});
 const setMetadata=(index,value)=>f.db.prepare('UPDATE v2_sources SET metadata_json=? WHERE id=?').run(value,rows[index].id);
 const explicit=JSON.stringify({productLinksExplicit:true,productIds:[]});
 setMetadata(0,explicit); // The old implicit link was deliberately removed.
 setMetadata(1,JSON.stringify({productIds:[foreign.id,rows[4].id,rows[8].id]}));
 setMetadata(2,JSON.stringify({productIds:[foreign.id]}));
 setMetadata(3,JSON.stringify({productIds:[...Array(500).fill(null),rows[4].id]}));
 setMetadata(4,'{not json'); // Malformed legacy metadata still has an implicit link.
 setMetadata(8,JSON.stringify({productLinksExplicit:1})); // Only the JSON boolean true disables it.
 setMetadata(9,JSON.stringify({productIds:rows[4].id}));
 f.db.prepare("UPDATE v2_products SET status='archived' WHERE id=?").run(rows[4].id);
 const expected=[];
 let cursor;
 do {
  const result=await f.page(cursor);
  expected.push(...result.sources.filter(row=>!row.productIds.length).map(row=>row.id));
  cursor=result.pageInfo.nextCursor;
 } while(cursor);
 assert.ok(expected.includes(rows[0].id) && expected.includes(rows[2].id) && expected.includes(rows[3].id));
 assert.ok(!expected.includes(rows[1].id) && !expected.includes(rows[4].id) && !expected.includes(rows[8].id));
 assert.ok(expected.includes(rows[9].id));
 const before=f.state(),seen=[];
 do {
  const response=await f.call('sources?link=unlinked&limit=17'+(cursor?'&cursor='+cursor:''));
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.summary.totalMatching,expected.length);
  assert.equal(result.summary.totalCaptured,122);
  assert.ok(result.sources.every(row=>!row.products.length && !row.productIds.length));
  seen.push(...result.sources.map(row=>row.id)); cursor=result.pageInfo.nextCursor;
 } while(cursor);
 assert.deepEqual(seen,expected);
 assert.deepEqual(f.state(),before);
});

test('filtered cursors keep their filter and shop when an anchor becomes linked',async t=>{
 const f=await setup(t), rows=await f.seed(8,{linked:false,media:false});
 const read=(options,cookie=f.cookie)=>f.call('sources?'+options,{cookie});
 const first=await(await read('link=unlinked&limit=2')).json();
 const cursor=first.pageInfo.nextCursor,allCursor=(await f.page(null,{limit:2})).pageInfo.nextCursor;
 for(const invalid of ['link=unlinked&cursor='+allCursor,'link=all&cursor='+cursor,'cursor='+cursor,'link=','link=other','link=all&link=unlinked']){
  assert.equal((await read(invalid)).status,400,invalid);
 }
 const other=await f.signup('other-filter-owner@example.test'),identity=await other.clone().json(),otherCookie=f.cookies(other);
 assert.equal((await read('link=unlinked',otherCookie)).status,404);
 assert.equal((await f.api('shops/'+identity.shop.id+'/sources?link=unlinked&cursor='+cursor,{cookie:otherCookie})).status,400);
 f.db.prepare("UPDATE v2_memberships SET role='viewer' WHERE shop_id=? AND account_id=?").run(f.shop.id,f.user.id);
 const insert=f.db.prepare('INSERT INTO v2_products (id,shop_id,title,created_at,updated_at) VALUES(?,?,?,?,?)');
 for(const row of rows.slice(1))insert.run(row.id,f.shop.id,'Linked piece',tiedDate,tiedDate);
 const end=await(await read('link=unlinked&cursor='+cursor)).json();
 assert.deepEqual(end.sources,[]);assert.equal(end.summary.totalMatching,1);assert.equal(end.pageInfo.hasMore,false);
 assert.equal((await(await read('link=unlinked')).json()).sources[0].id,rows[0].id);
 insert.run(rows[0].id,f.shop.id,'Last piece',tiedDate,tiedDate);
 const empty=await(await read('link=unlinked')).json();
 assert.deepEqual(empty.sources,[]);assert.equal(empty.summary.totalMatching,0);assert.equal(empty.summary.totalCaptured,8);
 assert.equal((await f.call('sources/'+rows[0].id+'/correct',{method:'POST',data:{}})).status,403);
});

test('a filtered page hydrates only matching source files and keeps link state from its count snapshot',async t=>{
 const f=await setup(t), rows=await f.seed(10), prepare=f.DB.prepare;
 let raced=false,mediaIds;
 f.DB.prepare=sql=>{
  assert.ok(!sql.startsWith('SELECT id,title,status FROM v2_products'),'Link state is already resolved by the filter');
  const statement=prepare(sql);
  if(sql.startsWith('SELECT a.*,s.source_id')){
   const bind=statement.bind;
   statement.bind=(...args)=>{
    mediaIds=JSON.parse(args[1]);
    f.db.prepare('INSERT INTO v2_products(id,shop_id,title,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run(rows[1].id,f.shop.id,'Just linked elsewhere',tiedDate,tiedDate);
    raced=true;
    return bind(...args);
   };
  }
  return statement;
 };
 const result=await(await f.call('sources?link=unlinked&limit=2')).json();
 assert.ok(raced);assert.deepEqual(mediaIds,[rows[1].id,rows[2].id]);
 assert.equal(result.summary.totalMatching,7);
 assert.deepEqual(result.sources.map(row=>row.products),[[],[]]);
 f.DB.prepare=prepare;
 const refresh=await(await f.call('sources?link=unlinked&limit=2')).json();
 assert.equal(refresh.summary.totalMatching,6);assert.equal(refresh.sources[0].id,rows[2].id);
});
