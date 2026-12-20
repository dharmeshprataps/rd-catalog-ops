import {shopApi} from './api.mjs';
import {canEditShop,requireShopEdit} from './permissions.mjs';
import {$,escape,setError,toast,buttonBusy} from './dom.mjs';

/** Correct only the source association. Product media and URLs are reviewed separately. */
export function openSourceCorrection(source,fromProductId,context,{onSaved,onEditGallery,sourcesPath='sources'}={}){
    if(!canEditShop(context))return ()=>{};
    const shop={id:context.shop.id},opener=document.activeElement,controller=new AbortController(),dialog=document.createElement('dialog');
    let disposed=false,loading=false,saving=false,complete=false,stale=false,products=[],currentSource=source;
    const current=()=>!disposed&&dialog.isConnected&&context.shop?.id===shop.id;
    dialog.className='small-dialog source-correction-dialog';dialog.id='source-correction';dialog.setAttribute('aria-labelledby','source-correction-title');
    dialog.innerHTML=`<form id="source-correction-form"><header class="dialog-header"><div><h2 id="source-correction-title">Correct a product link</h2></div><button type="button" class="icon-button" data-close-source-correction aria-label="Close product link correction">×</button></header><div class="dialog-body"><p class="source-correction-caption">${escape(source.caption||'Saved Instagram post')}</p><p id="source-correction-from" class="soft-note"></p><p class="muted">Only this saved post’s product association changes. Photos, videos, existing Instagram URLs and live pages stay as saved.</p><label class="field">Correction<select name="action"><option value="remove">Remove association</option><option value="move">Move to another product</option></select></label><label class="field" id="source-correction-target" hidden>Move to product<select name="toProductId" disabled><option value="">Choose a product</option></select></label><p id="source-correction-status" class="helper" role="status"></p><p id="source-correction-error" class="form-error" role="alert" hidden></p><button type="button" class="quiet-link" data-refresh-source-correction>Refresh saved links</button><p class="helper">Use Review gallery to change media in either product.</p><button type="button" class="button secondary" data-review-source-gallery="${escape(fromProductId)}">Review original gallery</button><button type="button" class="quiet-link" data-review-target-gallery hidden>Review destination gallery</button></div><footer class="dialog-footer"><button type="button" class="button secondary" data-close-source-correction>Close</button><button type="submit" class="button primary" id="save-source-correction" disabled>Remove association</button></footer></form>`;
    document.body.append(dialog);dialog.showModal();
    const form=$('#source-correction-form',dialog),submit=$('#save-source-correction',dialog),action=form.elements.action,target=form.elements.toProductId,status=$('#source-correction-status',dialog),error=$('#source-correction-error',dialog),refresh=$('[data-refresh-source-correction]',dialog);
    const associationPresent=()=>currentSource?.productIds?.includes(fromProductId)===true;
    const update=()=>{
        const moving=action.value==='move';$('#source-correction-target',dialog).hidden=!moving;target.disabled=loading||saving||complete||!moving;target.required=moving&&!complete;
        action.disabled=loading||saving||complete;submit.disabled=loading||saving||complete||stale||!associationPresent()||!Number.isInteger(currentSource?.version)||(moving&&!target.value);
        if(!saving)submit.textContent=moving?'Move association':'Remove association';
        const linked=(currentSource?.products||[]).find(product=>product.id===fromProductId),product=products.find(product=>product.id===fromProductId);
        $('#source-correction-from',dialog).textContent='Original product: '+(linked?.title||product?.title||'Product no longer available');
    };
    const close=({force=false}={})=>{if(disposed)return;if(saving&&!force){toast('Wait for the current correction to finish.');return;}disposed=true;controller.abort();dialog.close();dialog.remove();if(opener?.isConnected)opener.focus({preventScroll:true});};
    const load=async()=>{
        if(!current()||loading||saving||complete)return;loading=true;stale=true;setError(error,'');status.textContent='Checking the latest saved product links…';update();
        try{
            const [sources,items]=await Promise.all([shopApi(shop,sourcesPath,{signal:controller.signal}),shopApi(shop,'products',{signal:controller.signal})]);
            if(!current())return;currentSource=(sources.sources||[]).find(item=>item.id===source.id)||null;products=items.products||[];
            const previous=target.value;target.innerHTML='<option value="">Choose a product</option>'+products.filter(product=>product.id!==fromProductId&&product.status!=='archived').map(product=>`<option value="${escape(product.id)}">${escape(product.title)}${currentSource?.productIds?.includes(product.id)?' · already linked':''}</option>`).join('');if([...target.options].some(option=>option.value===previous))target.value=previous;
            stale=false;status.textContent=!currentSource?'This post is no longer in the displayed results. Close this dialog and refresh Imports to find it again.':!associationPresent()?'This post is no longer associated with the original product. No correction is needed.':'Choose whether to remove or move the association.';
        }catch(failure){if(current()){setError(error,failure);status.textContent='Refresh saved links before trying again.';}}
        finally{loading=false;if(current())update();}
    };
    for(const button of dialog.querySelectorAll('[data-close-source-correction]'))button.onclick=()=>close();
    dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
    refresh.onclick=load;action.onchange=update;target.onchange=update;
    dialog.addEventListener('click',async event=>{
        const review=event.target.closest('[data-review-source-gallery],[data-review-target-gallery]');if(!review||saving||loading||!current())return;
        const id=review.hasAttribute('data-review-target-gallery')?review.dataset.reviewTargetGallery:fromProductId;
        if(!id)return;buttonBusy(review,true,'Opening…');try{if(!await requireShopEdit(context)||!current())return;close();await onEditGallery?.(id);}catch(failure){if(current())setError(error,failure);else toast('Open Collection to review the product gallery.');}finally{buttonBusy(review,false);}
    });
    form.onsubmit=async event=>{
        event.preventDefault();if(saving||loading||complete||stale||submit.disabled||!form.reportValidity())return;
        const toProductId=action.value==='move'?target.value:null,expectedSourceVersion=currentSource.version;
        saving=true;setError(error,'');buttonBusy(submit,true,toProductId?'Moving…':'Removing…');update();
        try{
            if(!await requireShopEdit(context)||!current())return;
            const result=await shopApi(shop,'sources/'+encodeURIComponent(source.id)+'/correct',{method:'POST',data:{fromProductId,toProductId,expectedSourceVersion}});
            if(!current())return;
            complete=true;currentSource={...currentSource,...result.source};status.textContent=toProductId?'Association moved.':'Association removed.';
            submit.hidden=true;refresh.hidden=true;
            if(toProductId){const review=$('[data-review-target-gallery]',dialog);review.dataset.reviewTargetGallery=toProductId;review.hidden=false;}
            try{await onSaved?.(result);}catch{if(current())status.textContent+=' Refresh Imports to see the latest links.';}
        }catch(failure){
            if(!current())return;
            if(failure.status===409){stale=true;setError(error,'These product links changed in another session. Refresh saved links, review them, and choose again.');status.textContent='Your correction was not applied. Refresh before trying again.';}
            else if([401,403,404].includes(failure.status)){close({force:true});await context.refreshShop().catch(()=>{});}
            else setError(error,failure);
        }finally{saving=false;if(current()){buttonBusy(submit,false);update();}}
    };
    load();return close;
}
