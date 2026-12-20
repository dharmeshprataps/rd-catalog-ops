/** Shared source-selection fences and durable receipts for explicit seller intents. */
import {fail,first,sha256,validId} from './core.mjs';
import {positiveVersion} from './theme.mjs';
import {SOURCE_MEDIA_PROVENANCE} from './source-links.mjs';

export function selectedSourceIds(data){
 if(!validId(data.requestId)||!Array.isArray(data.assetIds)||!data.assetIds.length||data.assetIds.length>36
  ||data.assetIds.some(id=>!validId(id))||new Set(data.assetIds).size!==data.assetIds.length)
  fail(400,'Choose one to thirty-six unique saved files and a request ID for this selection.','invalid_source_selection');
 positiveVersion(data.expectedSourceVersion);
 return [...data.assetIds].sort();
}
export function selectedSourceFence(shopId,sourceId,media){
 return{sql:`(SELECT COUNT(*) FROM v2_source_assets edge JOIN v2_assets a ON a.id=edge.asset_id
  JOIN json_each(?) selected ON a.id=json_extract(selected.value,'$.id') AND edge.position=json_extract(selected.value,'$.position') AND a.kind=json_extract(selected.value,'$.kind')
  WHERE edge.source_id=? AND a.shop_id=? AND a.validation_status='ready' AND a.kind IN ('photo','video') AND a.provenance IN (${SOURCE_MEDIA_PROVENANCE}))=?`,
  args:[JSON.stringify(media.map(asset=>({id:asset.id,position:asset.position,kind:asset.kind}))),sourceId,shopId,media.length]};
}

export async function attachmentIntent(data,sourceId){
 if(data.assetIds===undefined&&data.requestId===undefined)return null;
 // Selection order is not an instruction to reorder the source. Sort only the
 // intent identity; the actual gallery append uses the current source order.
 const input={sourceId,productId:data.productId,assetIds:selectedSourceIds(data),expectedVersion:data.expectedVersion,expectedSourceVersion:data.expectedSourceVersion};
 return{id:data.requestId.toLowerCase(),input,inputHash:await sha256(JSON.stringify(input))};
}
export async function sourceIntentRecorded(env,shopId,intent,type,code='attachment_request_conflict'){
 if(!intent)return null;
 const event=await first(env,'SELECT shop_id,type,payload_json FROM v2_events WHERE id=?',intent.id);
 if(!event)return null;
 let payload;try{payload=JSON.parse(event.payload_json);}catch{}
 if(event.shop_id!==shopId||event.type!==type||payload?.inputHash!==intent.inputHash)
  fail(409,'This request ID already belongs to a different save. Review your selection before making a new request.',code);
 return payload;
}
export async function attachmentRecorded(env,shopId,intent){
 return Boolean(await sourceIntentRecorded(env,shopId,intent,'source_media_attachment'));
}
export function sourceIntentReceipt(env,shopId,intent,type,payload,stamp,fence,args){
 return env.DB.prepare(`INSERT INTO v2_events(id,shop_id,type,payload_json,created_at)
  SELECT ?,?,?,?,? WHERE ${fence}`).bind(intent.id,shopId,type,JSON.stringify(payload),stamp,...args);
}
export function attachmentReceipt(env,shopId,intent,media,addedMedia,stamp,fence,args){
 const payload={...intent.input,inputHash:intent.inputHash,selectedAssetIds:media.map(asset=>asset.id),addedMedia};
 return sourceIntentReceipt(env,shopId,intent,'source_media_attachment',payload,stamp,fence,args);
}
