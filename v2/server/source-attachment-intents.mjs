/** Durable receipts distinguish a deliberate new selection from an uncertain retry. */
import {fail,first,sha256,validId} from './core.mjs';
import {positiveVersion} from './theme.mjs';

export async function attachmentIntent(data,sourceId){
 if(data.assetIds===undefined&&data.requestId===undefined)return null;
 if(!validId(data.requestId)||!Array.isArray(data.assetIds)||!data.assetIds.length||data.assetIds.length>36
  ||data.assetIds.some(id=>!validId(id))||new Set(data.assetIds).size!==data.assetIds.length)
  fail(400,'Choose one to thirty-six unique saved files and a request ID for this selection.','invalid_source_selection');
 positiveVersion(data.expectedSourceVersion);
 // Selection order is not an instruction to reorder the source. Sort only the
 // intent identity; the actual gallery append uses the current source order.
 const input={sourceId,productId:data.productId,assetIds:[...data.assetIds].sort(),expectedVersion:data.expectedVersion,expectedSourceVersion:data.expectedSourceVersion};
 return{id:data.requestId.toLowerCase(),input,inputHash:await sha256(JSON.stringify(input))};
}
export async function attachmentRecorded(env,shopId,intent){
 if(!intent)return false;
 const event=await first(env,'SELECT shop_id,type,payload_json FROM v2_events WHERE id=?',intent.id);
 if(!event)return false;
 let payload;try{payload=JSON.parse(event.payload_json);}catch{}
 if(event.shop_id!==shopId||event.type!=='source_media_attachment'||payload?.inputHash!==intent.inputHash)
  fail(409,'This request ID already belongs to a different save. Review your selection before making a new request.','attachment_request_conflict');
 return true;
}
export function attachmentReceipt(env,shopId,intent,media,addedMedia,stamp,fence,args){
 const payload={...intent.input,inputHash:intent.inputHash,selectedAssetIds:media.map(asset=>asset.id),addedMedia};
 return env.DB.prepare(`INSERT INTO v2_events(id,shop_id,type,payload_json,created_at)
  SELECT ?,?,'source_media_attachment',?,? WHERE ${fence}`).bind(intent.id,shopId,JSON.stringify(payload),stamp,...args);
}
