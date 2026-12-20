import {canEditShop,requireShopEdit} from './permissions.mjs';
import {shopApi} from './api.mjs';
import {$,escape,mediaTile,setError,toast,buttonBusy,enableImageFallback} from './dom.mjs';

/** The seller chooses a target; no garment identity or commercial facts are inferred. */
export function openSourceAttachment(source,context,onSaved,{sourcesPath='sources'}={}){
 if(!canEditShop(context))return ()=>{};
 const shop={...context.shop},dialog=document.createElement('dialog');dialog.className='editor-dialog source-attachment-dialog';dialog.style.width='min(640px, calc(100vw - 24px))';dialog.style.padding='24px';
 let disposed=false,loading=false,saving=false,stale=false,products=[],currentSource=source;const controller=new AbortController(),opener=document.activeElement;
 const files=[...(source.photos||[]),...(source.videos||[])];
 dialog.innerHTML=`<form id="source-attachment-form"><div class="panel-heading"><h2 id="source-attachment-heading">Add this post to a product</h2><button type="button" class="icon-button" data-close-source-attachment aria-label="Close source attachment">×</button></div><p class="muted">Review these saved files and choose the product they belong to. Existing details, gallery order and the chosen cover stay unchanged.</p><div class="source-attachment-media">${files.map(asset=>mediaTile(asset)).join('')}</div><p class="helper">Only usable saved files are added. Duplicate files are skipped. You can review or remove attachments in the product editor before publishing.</p><label class="field">Existing product<select name="productId" required disabled><option value="">Loading your products…</option></select></label><p id="source-attachment-error" class="form-error" role="alert" hidden></p><p id="source-attachment-empty" class="helper" hidden></p><div class="form-pair"><button class="button secondary" type="button" data-refresh-source-products>Refresh products</button><button class="button primary" type="submit" id="attach-source-submit" disabled>Add saved media</button></div><p class="helper">Changes stay in your draft until you publish. This does not combine or delete products.</p></form>`;
 dialog.setAttribute('aria-labelledby','source-attachment-heading');document.body.append(dialog);dialog.showModal();enableImageFallback(dialog);
 const form=$('#source-attachment-form',dialog),select=form.elements.productId,submit=$('#attach-source-submit',dialog),error=$('#source-attachment-error',dialog);
 const close=({force=false}={})=>{if(saving&&!force){toast('Wait for the current attachment to finish.');return;}if(disposed)return;disposed=true;controller.abort();for(const video of dialog.querySelectorAll('video'))video.pause();dialog.close();dialog.remove();if(opener?.isConnected)opener.focus({preventScroll:true});};
 const load=async()=>{
  if(disposed||saving||loading)return;loading=true;$('[data-refresh-source-products]',dialog).disabled=true;select.disabled=true;submit.disabled=true;setError(error,'');
  try{const [data,sources]=await Promise.all([shopApi(shop,'products',{signal:controller.signal}),shopApi(shop,sourcesPath,{signal:controller.signal})]);if(disposed||context.shop?.id!==shop.id)return;currentSource=(sources.sources||[]).find(item=>item.id===source.id);if(!currentSource){stale=true;setError(error,'This post is no longer in the displayed results. Close this dialog and refresh Imports to find it again.');return;}stale=false;$('.source-attachment-media',dialog).innerHTML=[...(currentSource.photos||[]),...(currentSource.videos||[])].map(asset=>mediaTile(asset)).join('');enableImageFallback($('.source-attachment-media',dialog));const linked=new Set(currentSource.productIds||[]);products=(data.products||[]).filter(product=>product.status!=='archived'&&!linked.has(product.id));select.innerHTML='<option value="">Choose a product</option>'+products.map(product=>`<option value="${escape(product.id)}">${escape(product.title)}</option>`).join('');select.disabled=!products.length;submit.disabled=!products.length;const empty=$('#source-attachment-empty',dialog);empty.hidden=Boolean(products.length);empty.textContent='Create or restore a product in Collection, or open a product already linked to this post.';}
  catch(failure){if(!disposed){stale=true;setError(error,failure);}}
  finally{loading=false;if(!disposed)$('[data-refresh-source-products]',dialog).disabled=false;}
 };
 $('[data-close-source-attachment]',dialog).onclick=()=>close();dialog.addEventListener('cancel',event=>{event.preventDefault();close();});$('[data-refresh-source-products]',dialog).onclick=load;
 form.onsubmit=async event=>{
  event.preventDefault();if(saving||loading||stale||!form.reportValidity())return;const product=products.find(item=>item.id===select.value);if(!product)return;saving=true;buttonBusy(submit,true,'Adding…');select.disabled=true;setError(error,'');
  try{if(!await requireShopEdit(context)||disposed||!dialog.isConnected||context.shop?.id!==shop.id)return;const result=await shopApi(shop,`sources/${encodeURIComponent(source.id)}/attach`,{method:'POST',data:{productId:product.id,expectedVersion:product.version,expectedSourceVersion:currentSource.version}});if(disposed||context.shop?.id!==shop.id)return;saving=false;close();try{await onSaved(result);}catch{toast('The media was saved. Refresh Collection to review the product.');}}
  catch(failure){if(!disposed){setError(error,failure.status===409?'The product or saved post changed. Refresh products, review the current links, and try again.':failure);if(failure.status===409){stale=true;submit.disabled=true;}}}
  finally{saving=false;if(!disposed){buttonBusy(submit,false);select.disabled=!products.length;submit.disabled=stale||!products.length;}}
 };
 load();return close;
}
