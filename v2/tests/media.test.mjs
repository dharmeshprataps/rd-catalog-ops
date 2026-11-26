import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,origin} from './helpers.mjs';
import {png,mp4} from './media-fixtures.mjs';
import {inspectMedia,putAsset,handleMedia} from '../server/media.mjs';
import {handleCatalog} from '../server/catalog.mjs';

test('image containers, checksums, size and actual video tracks are validated independently of filenames',()=>{
 const image=png(),metadata=inspectMedia(image);assert.equal(metadata.kind,'photo');assert.equal(metadata.width,32);assert.equal(metadata.height,32);
 const corrupt=Buffer.from(image);corrupt[45]^=1;assert.throws(()=>inspectMedia(corrupt),error=>error.status===415);
 assert.throws(()=>inspectMedia(image.subarray(0,-4)),error=>error.status===415);assert.throws(()=>inspectMedia(Buffer.from('<html>Sign up to Instagram</html>')),error=>error.status===415);
 assert.throws(()=>inspectMedia(mp4({handler:'soun'})),error=>error.code==='audio_only');const movie=inspectMedia(mp4());assert.equal(movie.kind,'video');assert.equal(movie.width,360);assert.equal(movie.durationMs,2000);assert.equal(movie.requiresDecode,true);
 assert.throws(()=>inspectMedia(mp4().subarray(0,-2)),error=>error.status===415);
});
test('assets persist provenance and immutable hashes; pending videos queue full decode once',async t=>{
 const f=await fixture(t),signed=await f.signup(),{shop,user}=await signed.json();
 const one=await putAsset(f.env,shop.id,{bytes:png(),provenance:'seller_upload'}),two=await putAsset(f.env,shop.id,{bytes:png(),provenance:'seller_upload'});assert.equal(one.id,two.id);assert.equal(one.validationStatus,'ready');assert.equal(f.objects.size,1);
 const stored=f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(one.id);assert.equal(stored.provenance,'seller_upload');assert.equal(JSON.parse(stored.quality_json).checks.includes('crc'),true);assert.match(stored.sha256,/^[a-f0-9]{64}$/);
 const movie=await putAsset(f.env,shop.id,{bytes:mp4(),provenance:'seller_upload'});assert.equal(movie.validationStatus,'pending');assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM v2_jobs').get().count,1);assert.equal((await putAsset(f.env,shop.id,{bytes:mp4(),provenance:'seller_upload'})).id,movie.id);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM v2_jobs').get().count,1);
 await assert.rejects(handleMedia(new Request(origin+'/api/v2/media/'+movie.id),f.env,movie.id,user),error=>error.status===404);
});
test('private media needs exact membership and supports byte ranges without a client shop header',async t=>{
 const f=await fixture(t),{user,shop}=await(await f.signup()).json(),other=(await(await f.signup('other@example.test')).json()).user;
 const bytes=png(),asset=await putAsset(f.env,shop.id,{bytes,provenance:'seller_upload'});
 for(const viewer of [null,other])await assert.rejects(handleMedia(new Request(origin+'/api/v2/media/'+asset.id),f.env,asset.id,viewer),error=>error.status===404);
 const response=await handleMedia(new Request(origin+'/api/v2/media/'+asset.id,{headers:{range:'bytes=5-12'}}),f.env,asset.id,user);assert.equal(response.status,206);assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes.subarray(5,13));assert.equal(response.headers.get('content-range'),`bytes 5-12/${bytes.length}`);
 const invalid=await handleMedia(new Request(origin+'/api/v2/media/'+asset.id,{headers:{range:'bytes=999999-'}}),f.env,asset.id,user);assert.equal(invalid.status,416);
 f.db.prepare('DELETE FROM v2_memberships WHERE shop_id=? AND account_id=?').run(shop.id,user.id);await assert.rejects(handleMedia(new Request(origin+'/api/v2/media/'+asset.id),f.env,asset.id,user),error=>error.status===404);
});
test('incomplete object writes retain a retryable receipt and seller upload cannot spoof source provenance',async t=>{
 const f=await fixture(t),{user,shop}=await(await f.signup()).json();f.bucket.failPut=true;
 await assert.rejects(putAsset(f.env,shop.id,{bytes:png(),provenance:'seller_upload'}));assert.equal(f.db.prepare('SELECT validation_status FROM v2_assets').get().validation_status,'uploading');
 f.bucket.failPut=false;const asset=await putAsset(f.env,shop.id,{bytes:png(),provenance:'seller_upload'});assert.equal(asset.validationStatus,'ready');assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM v2_assets').get().count,1);
 const form=new FormData();form.set('file',new Blob([png()],{type:'image/png'}),'photo.png');form.set('origin','instagram_original');await assert.rejects(handleCatalog(f.request('/api/v2/shops/'+shop.id+'/assets',{method:'POST',body:form}),f.env,user,shop.id,'assets'),error=>error.status===400);
});
test('derived frames require an exact ready video parent and matching parent hash',async t=>{
 const f=await fixture(t),{shop}=await(await f.signup()).json(),movie=await putAsset(f.env,shop.id,{bytes:mp4(),provenance:'seller_upload'}),row=f.db.prepare('SELECT * FROM v2_assets WHERE id=?').get(movie.id);
 await assert.rejects(putAsset(f.env,shop.id,{bytes:png(),provenance:'video_frame',parentAssetId:movie.id,frameTimestampMs:100,quality:{parentSha256:row.sha256}}),error=>error.code==='invalid_provenance');
 f.db.prepare("UPDATE v2_assets SET validation_status='ready' WHERE id=?").run(movie.id);
 await assert.rejects(putAsset(f.env,shop.id,{bytes:png(),provenance:'video_frame',parentAssetId:movie.id,frameTimestampMs:100,quality:{parentSha256:'wrong'}}),error=>error.code==='invalid_provenance');
 const frame=await putAsset(f.env,shop.id,{bytes:png(),provenance:'video_frame',parentAssetId:movie.id,frameTimestampMs:100,quality:{parentSha256:row.sha256}});assert.equal(frame.validationStatus,'ready');assert.equal(frame.provenance,'video_frame');
});
