/** Stored gallery decoding shared by owner views, public projections and media access. */
const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const safeId = value => typeof value === 'string' && ID.test(value);
function array(value,max) {
  if(typeof value!=='string'||value.length>32768)return [];
  try { const result=JSON.parse(value);return Array.isArray(result)&&result.length<=max?result:[]; } catch { return []; }
}
export function storedProductGallery(product={}) {
  let photoMediaIds=array(product.photo_media_ids_json,24).filter(safeId);
  photoMediaIds=[...new Set(photoMediaIds)];
  if(!photoMediaIds.length&&safeId(product.photo_media_id))photoMediaIds=[product.photo_media_id];
  let reels=array(product.reels_json,12).filter(entry=>entry&&typeof entry==='object'&&!Array.isArray(entry)).map(entry=>({...(safeId(entry.mediaId)?{mediaId:entry.mediaId}:{}),...(typeof entry.url==='string'&&entry.url.length<=500&&entry.url?{url:entry.url}:{})})).filter(entry=>entry.mediaId||entry.url);
  if(!reels.length&&(safeId(product.video_media_id)||product.reel_url))reels=[{...(safeId(product.video_media_id)?{mediaId:product.video_media_id}:{}),...(typeof product.reel_url==='string'&&product.reel_url?{url:product.reel_url}:{})}];
  const coverMediaId=photoMediaIds.includes(product.photo_media_id)?product.photo_media_id:photoMediaIds[0]??null;
  return {photoMediaIds,reels,coverMediaId};
}
export function coverFirstPhotoIds(product) {
  const {photoMediaIds,coverMediaId}=storedProductGallery(product);
  return coverMediaId?[coverMediaId,...photoMediaIds.filter(id=>id!==coverMediaId)]:photoMediaIds;
}
