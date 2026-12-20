/** Original byte storage and visibility; screenshots are never inferred as sources. */
import {Buffer} from 'node:buffer';
import {fail,json,first,all,uuid,sha256,nowIso} from './core.mjs';
import {requireMembership,requireShopEditor,SHOP_EDITOR_EXISTS} from './auth.mjs';

const PHOTO_LIMIT=8*1024*1024,VIDEO_LIMIT=25*1024*1024;
const ORIGINS=['seller_upload','instagram_original','video_frame'];
const ascii=(bytes,start,end)=>Buffer.from(bytes.subarray(start,end)).toString('ascii');
const dimensions=(width,height)=>{if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<15||height<15||width>16384||height>16384||width*height>40_000_000||width/height>16||height/width>16)fail(415,'Use a complete image with supported dimensions.','invalid_image');return{width,height};};
const CRC_TABLE=Uint32Array.from({length:256},(_,i)=>{let n=i;for(let bit=0;bit<8;bit++)n=(n>>>1)^(0xedb88320&-(n&1));return n>>>0;});
function crc32(bytes){let n=0xffffffff;for(const byte of bytes)n=CRC_TABLE[(n^byte)&255]^(n>>>8);return(n^0xffffffff)>>>0;}

export function inspectMedia(input){
 const bytes=Buffer.from(input);if(bytes.length<24)fail(415,'Use a complete JPEG, PNG, WebP or MP4 file.','invalid_media');
 if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))){
  if(bytes.length>PHOTO_LIMIT)fail(413,'Photos must be 8 MiB or smaller.','file_too_large');
  let pos=8,width,height,ended=false,data=false,count=0;
  while(pos<bytes.length){if(++count>10000||pos+12>bytes.length)fail(415,'The PNG is incomplete.','invalid_image');const len=bytes.readUInt32BE(pos),type=ascii(bytes,pos+4,pos+8),end=pos+12+len;if(end>bytes.length||len>PHOTO_LIMIT)fail(415,'The PNG is incomplete.','invalid_image');if(crc32(bytes.subarray(pos+4,end-4))!==bytes.readUInt32BE(end-4))fail(415,'The PNG failed its integrity check.','invalid_image');if(pos===8){if(type!=='IHDR'||len!==13)fail(415,'The PNG header is invalid.','invalid_image');width=bytes.readUInt32BE(pos+8);height=bytes.readUInt32BE(pos+12);}if(type==='acTL')fail(415,'Use a still product photo.','invalid_image');if(type==='IDAT'&&len)data=true;if(type==='IEND'){if(len!==0||end!==bytes.length)fail(415,'The PNG is incomplete.','invalid_image');ended=true;}pos=end;}
  if(!ended||!data)fail(415,'The PNG is incomplete.','invalid_image');return{kind:'photo',mimeType:'image/png',...dimensions(width,height),durationMs:null,checks:['png_chunks','crc','dimensions']};
 }
 if(bytes[0]===255&&bytes[1]===216){
  if(bytes.length>PHOTO_LIMIT)fail(413,'Photos must be 8 MiB or smaller.','file_too_large');if(bytes.at(-2)!==255||bytes.at(-1)!==217)fail(415,'The JPEG is incomplete.','invalid_image');let pos=2,width,height,sos=false,count=0;
  while(pos+4<=bytes.length){if(++count>10000||bytes[pos++]!==255)fail(415,'The JPEG header is invalid.','invalid_image');while(bytes[pos]===255)pos++;const marker=bytes[pos++];if(marker===0xda){sos=true;break;}if(marker===1||marker>=0xd0&&marker<=0xd7)continue;const len=bytes.readUInt16BE(pos);if(len<2||pos+len>bytes.length)fail(415,'The JPEG is incomplete.','invalid_image');if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)){if(len<8)fail(415,'The JPEG header is invalid.','invalid_image');height=bytes.readUInt16BE(pos+3);width=bytes.readUInt16BE(pos+5);}pos+=len;}
  if(!sos)fail(415,'The JPEG has no image data.','invalid_image');return{kind:'photo',mimeType:'image/jpeg',...dimensions(width,height),durationMs:null,checks:['jpeg_markers','dimensions']};
 }
 if(ascii(bytes,0,4)==='RIFF'&&ascii(bytes,8,12)==='WEBP'){
  if(bytes.length>PHOTO_LIMIT)fail(413,'Photos must be 8 MiB or smaller.','file_too_large');if(bytes.readUInt32LE(4)+8!==bytes.length)fail(415,'The WebP is incomplete.','invalid_image');let pos=12,width,height,hasData=false,count=0;
  while(pos<bytes.length){if(++count>10000||pos+8>bytes.length)fail(415,'The WebP is incomplete.','invalid_image');const codec=ascii(bytes,pos,pos+4),len=bytes.readUInt32LE(pos+4),start=pos+8,end=start+len;if(end+(len%2)>bytes.length)fail(415,'The WebP is incomplete.','invalid_image');if(codec==='VP8X'&&len>=10){if(bytes[start]&2)fail(415,'Use a still product photo.','invalid_image');width=bytes.readUIntLE(start+4,3)+1;height=bytes.readUIntLE(start+7,3)+1;}else if(codec==='VP8 '&&len>=10&&bytes[start+3]===0x9d&&bytes[start+4]===1&&bytes[start+5]===0x2a){width??=bytes.readUInt16LE(start+6)&0x3fff;height??=bytes.readUInt16LE(start+8)&0x3fff;hasData=true;}else if(codec==='VP8L'&&len>=5&&bytes[start]===0x2f){const bits=bytes.readUInt32LE(start+1);width??=(bits&0x3fff)+1;height??=((bits>>>14)&0x3fff)+1;hasData=true;}pos=end+(len%2);}
  if(!hasData)fail(415,'The WebP has no image data.','invalid_image');return{kind:'photo',mimeType:'image/webp',...dimensions(width,height),durationMs:null,checks:['webp_chunks','dimensions']};
 }
 if(ascii(bytes,4,8)!=='ftyp')fail(415,'Use a JPEG, PNG, WebP or MP4 file.','unsupported_media');
 if(bytes.length>VIDEO_LIMIT)fail(413,'Videos must be 25 MiB or smaller.','file_too_large');
 let count=0;
 const boxes=(start,end)=>{const out=[];while(start<end){if(++count>20000||end-start<8)fail(415,'Use a complete MP4 video.','invalid_video');let size=bytes.readUInt32BE(start),header=8;if(size===1){if(end-start<16)fail(415,'Use a complete MP4 video.','invalid_video');const large=bytes.readBigUInt64BE(start+8);if(large>BigInt(Number.MAX_SAFE_INTEGER))fail(415,'Use a supported MP4 video.','invalid_video');size=Number(large);header=16;}else if(size===0)size=end-start;if(size<header||start+size>end)fail(415,'Use a complete MP4 video.','invalid_video');out.push({type:ascii(bytes,start+4,start+8),start:start+header,end:start+size});start+=size;}return out;};
 const top=boxes(0,bytes.length),moov=top.find(b=>b.type==='moov'),mdat=top.find(b=>b.type==='mdat');if(!moov||!mdat||mdat.end-mdat.start<32)fail(415,'Use a complete MP4 with video data.','invalid_video');
 const movie=boxes(moov.start,moov.end);let width=null,height=null,durationMs=null,video=false;
 for(const track of movie.filter(b=>b.type==='trak')){const children=boxes(track.start,track.end),mdia=children.find(b=>b.type==='mdia');if(!mdia)continue;const inner=boxes(mdia.start,mdia.end),handler=inner.find(b=>b.type==='hdlr');if(!handler||handler.end-handler.start<12||ascii(bytes,handler.start+8,handler.start+12)!=='vide')continue;video=true;const tkhd=children.find(b=>b.type==='tkhd');if(tkhd&&tkhd.end-tkhd.start>=8){width=bytes.readUInt32BE(tkhd.end-8)/65536;height=bytes.readUInt32BE(tkhd.end-4)/65536;}const mdhd=inner.find(b=>b.type==='mdhd');if(mdhd){const version=bytes[mdhd.start],offset=version===1?20:12;if(mdhd.end-mdhd.start>=offset+(version===1?12:8)){const scale=bytes.readUInt32BE(mdhd.start+offset),duration=version===1?Number(bytes.readBigUInt64BE(mdhd.start+offset+4)):bytes.readUInt32BE(mdhd.start+offset+4);if(scale>0&&duration>0)durationMs=Math.round(duration/scale*1000);}}break;}
 if(!video)fail(415,'The MP4 must contain a video track; audio-only files are not accepted.','audio_only');
 return{kind:'video',mimeType:'video/mp4',width,height,durationMs,checks:['mp4_boxes','video_track','media_data'],requiresDecode:true};
}

export function assetView(row){return row?{id:row.id,url:`/api/v2/media/${row.id}`,kind:row.kind,mimeType:row.mime_type,byteSize:row.byte_size,width:row.width,height:row.height,durationMs:row.duration_ms,provenance:row.provenance,validationStatus:row.validation_status==='uploading'?'pending':row.validation_status,createdAt:row.created_at}:null;}
async function checkWriteGuard(env,guard){
 if(!guard)return;
 if(guard.validate){await guard.validate();return;}
 if(!await first(env,`SELECT 1 AS allowed WHERE (${guard.sql})`,...guard.args))fail(409,'The media job expired or was cancelled.','lease_expired');
}
export async function queueMediaValidation(env,shopId,assetId,{retry=false,checks=[],guard=null}={}){
 await checkWriteGuard(env,guard);
 const stamp=nowIso(),statements=[],condition=guard?` AND (${guard.sql})`:'',args=()=>guard?[...guard.args]:[];
 // Recovery is deliberate: only a fresh upload of these exact original bytes
 // can revive terminal processing. An active lease or a ready asset stays intact.
 if(retry)statements.push(env.DB.prepare(`UPDATE v2_assets SET validation_status='pending',quality_json=? WHERE id=? AND shop_id=? AND kind='video' AND provenance='seller_upload' AND validation_status IN ('pending','rejected') AND (NOT EXISTS(SELECT 1 FROM v2_jobs WHERE shop_id=? AND request_id=?) OR EXISTS(SELECT 1 FROM v2_jobs WHERE shop_id=? AND request_id=? AND kind='media_validation' AND status IN ('failed','cancelled') AND json_extract(input_json,'$.assetId')=?))${condition}`).bind(JSON.stringify({checks}),assetId,shopId,shopId,assetId,shopId,assetId,assetId,...args()));
 statements.push(env.DB.prepare(`INSERT INTO v2_jobs(id,shop_id,kind,status,stage,request_id,input_json,progress_json,attempts,created_at,updated_at) SELECT ?,?,'media_validation','queued','validate',?,?,'{}',0,?,? WHERE EXISTS(SELECT 1 FROM v2_assets WHERE id=? AND shop_id=? AND kind='video' AND provenance='seller_upload' AND validation_status='pending')${condition} ON CONFLICT(shop_id,request_id) DO UPDATE SET status='queued',stage='validate',attempts=0,error_code=NULL,error_message=NULL,lease_token_hash=NULL,lease_expires_at=NULL,progress_json='{}',updated_at=excluded.updated_at WHERE ?=1 AND v2_jobs.kind='media_validation' AND v2_jobs.status IN ('failed','cancelled') AND json_extract(v2_jobs.input_json,'$.assetId')=excluded.request_id${condition}`).bind(uuid(),shopId,assetId,JSON.stringify({assetId}),stamp,stamp,assetId,shopId,...args(),retry?1:0,...args()));
 await env.DB.batch(statements);
 await checkWriteGuard(env,guard);
}
export async function putAsset(env,shopId,{bytes,provenance='seller_upload',sourcePostId=null,parentAssetId=null,frameTimestampMs=null,quality={},guard=null}={}){
 if(!env.BUCKET?.put)fail(503,'Media storage is temporarily unavailable.','media_unavailable');if(!ORIGINS.includes(provenance))fail(400,'This image source is not supported.','invalid_provenance');
 const checkGuard=()=>checkWriteGuard(env,guard);
 await checkGuard();
 const content=new Uint8Array(bytes),metadata=inspectMedia(content),digest=await sha256(content),stamp=nowIso();
 if(provenance==='video_frame'){
  const parent=parentAssetId?await first(env,'SELECT * FROM v2_assets WHERE id=? AND shop_id=?',parentAssetId,shopId):null;
  if(metadata.kind!=='photo'||!parent||parent.kind!=='video'||parent.validation_status!=='ready'||!Number.isFinite(frameTimestampMs)||frameTimestampMs<0||parent.duration_ms&&frameTimestampMs>parent.duration_ms||quality.parentSha256!==parent.sha256)fail(400,'A frame must be linked to its verified original video.','invalid_provenance');
 }
 if(sourcePostId&&!await first(env,'SELECT id FROM v2_sources WHERE id=? AND shop_id=?',sourcePostId,shopId))fail(400,'This source belongs to a different shop.','invalid_source');
 let row=await first(env,'SELECT * FROM v2_assets WHERE shop_id=? AND sha256=?',shopId,digest);
 if(row&&row.validation_status!=='uploading'){
  if(provenance==='seller_upload'&&row.provenance==='seller_upload'&&row.kind==='video'&&['pending','rejected'].includes(row.validation_status)){
   await queueMediaValidation(env,shopId,row.id,{retry:true,checks:metadata.checks,guard});
   row=await first(env,'SELECT * FROM v2_assets WHERE id=? AND shop_id=?',row.id,shopId);
  }
  await checkGuard();return assetView(row);
 }
 if(!row){
  const id=uuid(),key=`v2/${shopId}/assets/${digest}`;
  await env.DB.prepare(`INSERT INTO v2_assets(id,shop_id,object_key,sha256,kind,mime_type,byte_size,width,height,duration_ms,provenance,source_post_id,parent_asset_id,frame_timestamp_ms,validation_status,quality_json,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,'uploading',?,? WHERE (SELECT COUNT(*) FROM v2_assets WHERE shop_id=?)<1000 AND (SELECT COALESCE(SUM(byte_size),0) FROM v2_assets WHERE shop_id=?)+?<=536870912${guard?` AND (${guard.sql})`:""} ON CONFLICT(shop_id,sha256) DO NOTHING`).bind(id,shopId,key,digest,metadata.kind,metadata.mimeType,content.length,metadata.width,metadata.height,metadata.durationMs,provenance,sourcePostId,parentAssetId,frameTimestampMs,JSON.stringify({...quality,checks:metadata.checks}),stamp,shopId,shopId,content.length,...(guard?guard.args:[])).run();
  row=await first(env,'SELECT * FROM v2_assets WHERE shop_id=? AND sha256=?',shopId,digest);await checkGuard();if(!row)fail(429,'This shop has reached its media storage allowance.','media_limit');
 }
 await checkGuard();
 await env.BUCKET.put(row.object_key,content,{httpMetadata:{contentType:metadata.mimeType}});
 await checkGuard();
 const status=metadata.kind==='video'?'pending':'ready';
 await env.DB.prepare(`UPDATE v2_assets SET validation_status=? WHERE id=? AND validation_status='uploading'${guard?` AND (${guard.sql})`:''}`).bind(status,row.id,...(guard?guard.args:[])).run();
 await checkGuard();
 if(status==='pending'&&provenance==='seller_upload')await queueMediaValidation(env,shopId,row.id,{guard});
 return assetView(await first(env,'SELECT * FROM v2_assets WHERE id=?',row.id));
}
async function bounded(request,max){const n=request.headers.get('content-length');if(n&&(!/^\d+$/.test(n)||Number(n)>max))fail(413,'This upload is too large.','file_too_large');const reader=request.body?.getReader();if(!reader)fail(400,'Choose a photo or video.','missing_file');const parts=[];let size=0;try{for(;;){const{done,value}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();fail(413,'This upload is too large.','file_too_large');}parts.push(value);}}finally{reader.releaseLock();}return Buffer.concat(parts,size);}
export async function uploadAsset(request,env,shopId,accountId){
 if(typeof accountId!=='string'||!accountId)fail(401,'Sign in to upload shop media.','sign_in_required');
 await requireShopEditor(env,accountId,shopId);
 const guard={sql:SHOP_EDITOR_EXISTS,args:[shopId,accountId],validate:()=>requireShopEditor(env,accountId,shopId)};
 if(!/^multipart\/form-data\s*;/i.test(request.headers.get('content-type')||''))fail(415,'Upload photos and videos using the upload control.','invalid_upload');
 const bytes=await bounded(request,VIDEO_LIMIT+65536);let form;try{form=await new Response(bytes,{headers:{'content-type':request.headers.get('content-type')}}).formData();}catch{fail(400,'The upload could not be read.','invalid_upload');}
 const entries=[...form.entries()];if(entries.length!==2||new Set(entries.map(([key])=>key)).size!==2||entries.some(([key])=>!['file','origin'].includes(key))||form.get('origin')!=='seller_upload')fail(400,'Choose one original photo or video.','invalid_upload');
 const file=form.get('file');if(!file||typeof file==='string')fail(400,'Choose one photo or video.','missing_file');return json({asset:await putAsset(env,shopId,{bytes:await file.arrayBuffer(),provenance:'seller_upload',guard})},201);
}
function byteRange(header,size){if(!header)return null;const match=/^bytes=(\d*)-(\d*)$/.exec(header);if(!match||!match[1]&&!match[2])return false;let start,end;if(!match[1]){const suffix=Number(match[2]);if(!suffix)return false;start=Math.max(0,size-suffix);end=size-1;}else{start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),size-1):size-1;}return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&start<size&&end>=start?{offset:start,length:end-start+1}:false;}
export async function handleMedia(request,env,assetId,user=null){
 if(!['GET','HEAD'].includes(request.method))fail(405,'Use GET to read media.','method_not_allowed');
 const row=await first(env,"SELECT * FROM v2_assets WHERE id=? AND validation_status='ready'",assetId);if(!row)fail(404,'Image or video unavailable.','media_not_found');
 let authorised=false;if(user){try{await requireMembership(env,user.id,row.shop_id);authorised=true;}catch{/* Public visibility is checked independently of account identity. */}}
 if(!authorised)authorised=Boolean(await first(env,'SELECT a.asset_id FROM v2_publication_assets a JOIN v2_publications p ON p.id=a.publication_id JOIN v2_shops s ON s.published_revision_id=p.id AND p.shop_id=s.id WHERE a.asset_id=? AND s.id=? LIMIT 1',assetId,row.shop_id));
 if(!authorised)fail(404,'Image or video unavailable.','media_not_found');
 const headers={'content-type':row.mime_type,'cache-control':'private, no-store','x-content-type-options':'nosniff','accept-ranges':'bytes','etag':`"${row.sha256}"`};
 const range=byteRange(request.headers.get('range'),row.byte_size);if(range===false)return new Response(null,{status:416,headers:{...headers,'content-range':`bytes */${row.byte_size}`}});
 const object=await env.BUCKET.get(row.object_key,range?{range}:undefined);if(!object)fail(404,'Image or video unavailable.','media_not_found');headers['content-length']=String(range?range.length:row.byte_size);if(range)headers['content-range']=`bytes ${range.offset}-${range.offset+range.length-1}/${row.byte_size}`;
 let body=object.body;if(!body&&object.arrayBuffer)body=await object.arrayBuffer();
 if(range&&body instanceof Uint8Array&&body.byteLength===row.byte_size)body=body.slice(range.offset,range.offset+range.length);
 return new Response(request.method==='HEAD'?null:body,{status:range?206:200,headers});
}
