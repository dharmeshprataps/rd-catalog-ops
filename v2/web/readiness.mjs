import {shopApi} from './api.mjs';
import {$,escape,buttonBusy} from './dom.mjs';
import {canEditShop} from './permissions.mjs';
import {openProductEditor} from './products.mjs';

/** A read-only checklist for the saved draft; publication remains a seller action. */
export function mountPublicationReadiness(host,context){
 let stopped=false,loading=false,actions=[];
 const controller=new AbortController();
 const showLoading=()=>{host.innerHTML='<p class="eyebrow">BEFORE YOU SHARE</p><h2>Getting ready to publish</h2><p class="helper" role="status">Checking your saved draft…</p>';};
 const refresh=async()=>{
  if(stopped||loading)return;loading=true;showLoading();
  try{
   const {readiness}=await shopApi(context.shop,'readiness',{signal:controller.signal});if(stopped)return;actions=[];
   const missing=readiness.checks.filter(check=>!check.complete).length;
   const button=action=>{if(!readiness.canPublish||!canEditShop(context))return ''; const index=actions.push(action)-1;return `<button type="button" class="quiet-link" data-readiness-action="${index}">${escape(action.label)}</button>`;};
   const pending=readiness.optionalVideos.pending,rejected=readiness.optionalVideos.rejected;
   host.innerHTML=`<div class="panel-heading"><div><p class="eyebrow">BEFORE YOU SHARE</p><h2>${readiness.ready?'Your saved draft is ready':`Finish ${missing} ${missing===1?'step':'steps'} to publish`}</h2></div><button type="button" class="quiet-link" data-readiness-refresh>Check again</button></div><p class="helper" role="status">${readiness.published?'Customers see your last publication. Saved changes stay private until you publish again.':'Preview privately while you finish these details. Publishing creates your customer website.'} Save any unsaved changes before checking.</p><ul class="readiness-checks">${readiness.checks.map(check=>`<li data-readiness-check="${escape(check.id)}"><div><strong>${escape(check.label)}</strong><span class="readiness-state">${check.complete?'Complete':'Needed'}</span><p>${escape(check.detail)}</p></div>${check.complete?'':`<div class="readiness-actions">${check.actions.map(button).join('')}</div>`}</li>`).join('')}</ul>${pending?`<p class="soft-note" data-readiness-video-pending>${pending} ${pending===1?'video is':'videos are'} still processing. Ready photos can be published now. Publish again after processing to include the video.</p>`:''}${rejected?`<p class="soft-note">${rejected} ${rejected===1?'video needs':'videos need'} attention and will be left out. ${button({view:'media',label:'Review videos'})}</p>`:''}${!readiness.canPublish?'<p class="soft-note">An owner or editor can publish this website.</p>':''}`;
  }catch(error){if(!stopped){actions=[];host.innerHTML='<p class="eyebrow">BEFORE YOU SHARE</p><h2>Check your publication details</h2><p class="form-error" role="alert">The checklist could not be loaded. Your saved draft is safe.</p><button type="button" class="button secondary" data-readiness-refresh>Try again</button>';}}
  finally{loading=false;}
 };
 const click=async event=>{
  if(event.target.closest('[data-readiness-refresh]')){await refresh();return;}
  const target=event.target.closest('[data-readiness-action]');if(!target)return;const action=actions[Number(target.dataset.readinessAction)];
  if(!canEditShop(context)||!action||!['collection','website','settings','media'].includes(action.view))return;
  buttonBusy(target,true,'Opening…');
  try{
   await context.navigate(action.view);
   if(action.view==='collection'&&$('#collection-grid')){
    const product=action.productId?context.products.find(item=>item.id===action.productId):null;
    if(product)openProductEditor(product,context);
   }
   const fields={name:'#shop-settings-form [name="name"]',whatsappNumber:'#shop-settings-form [name="whatsappNumber"]','pick-logo':'#pick-logo','pick-hero':'#pick-hero'};
   const field=fields[action.field]&&$(fields[action.field]);if(field){field.scrollIntoView({block:'center',behavior:'smooth'});field.focus({preventScroll:true});}
  }finally{if(target.isConnected)buttonBusy(target,false);}
 };
 host.addEventListener('click',click);
 return{refresh,dispose(){stopped=true;controller.abort();host.removeEventListener('click',click);}};
}
