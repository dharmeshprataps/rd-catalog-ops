import {shopApi} from './api.mjs';
import {$,escape,buttonBusy,setError} from './dom.mjs';
import {canEditShop} from './permissions.mjs';
import {openProductEditor} from './products.mjs';

/** Progress comes from saved backend facts; opening this panel never starts work. */
export function mountOnboarding(host,context){
 const shopId=context.shop.id,controller=new AbortController();let stopped=false,loading=false,actions=[];
 const current=()=>!stopped&&context.shop?.id===shopId;
 const actionButton=(action,className='quiet-link')=>{const index=actions.push(action)-1;return `<button type="button" class="${className}" data-onboarding-action="${index}">${escape(action.label)}</button>`;};
 const refresh=async()=>{
  if(!current()||loading)return;loading=true;host.innerHTML='<p class="eyebrow">YOUR SHOP SETUP</p><h2>Get your shop ready</h2><p class="helper" role="status">Opening your saved progress…</p>';
  try{const {onboarding:setup}=await shopApi({id:shopId},'onboarding',{signal:controller.signal});if(!current())return;actions=[];
   const counts=setup.counts,editable=setup.canEdit===true&&canEditShop(context);
   host.innerHTML=`<div class="panel-heading"><div><p class="eyebrow">YOUR SHOP SETUP</p><h2>${setup.published?'Your website is published':'Get your shop ready'}</h2><p class="muted">${setup.published?'Customers see your last publication. Later saved edits stay private until you publish again.':'Start with your content, then confirm the details. You can finish these steps in any order.'}</p></div><button type="button" class="quiet-link" data-onboarding-refresh>Refresh progress</button></div><div class="onboarding-progress"><progress max="${setup.total}" value="${setup.completedCount}" aria-label="Completed shop setup steps"></progress><span>${setup.completedCount} of ${setup.total} essentials complete</span></div><div class="onboarding-facts"><span>${counts.readyPhotos} ready photos</span><span>${counts.sources} saved posts</span><span>${counts.products} products</span></div>${setup.nextAction&&editable?`<div class="onboarding-next"><p class="eyebrow">YOUR NEXT STEP</p>${actionButton(setup.nextAction,'button primary')}<p class="helper">Your progress is saved with this shop.</p></div>`:''}${!editable?'<p class="soft-note">You can review this shop. An owner or editor can finish setup and publish.</p>':''}<details class="onboarding-steps" ${setup.published?'':'open'}><summary>${setup.published?'Review setup and saved draft':'Your setup checklist'}</summary><ul>${setup.steps.map(step=>`<li data-onboarding-step="${escape(step.id)}"><div><strong>${escape(step.label)}</strong><span>${step.complete?'Complete':'To do'}</span><p>${escape(step.detail)}</p></div>${!step.complete&&editable?actionButton(step.action):''}</li>`).join('')}</ul></details><div class="onboarding-optional"><p class="helper">Optional: make the website your own and add measurements when available.</p>${editable?setup.optional.map(item=>actionButton(item.action)).join(''):''}${counts.products?'<button type="button" class="quiet-link" data-onboarding-preview>Preview saved draft</button>':''}</div><p class="form-error" data-onboarding-error role="alert" hidden></p>`;
  }catch(error){if(current()){actions=[];host.innerHTML='<p class="eyebrow">YOUR SHOP SETUP</p><h2>Get your shop ready</h2><p class="form-error" role="alert">Setup progress could not load. Your collection and saved work are still available below.</p><button type="button" class="button secondary" data-onboarding-refresh>Try again</button>';}}
  finally{loading=false;}
 };
 const click=async event=>{
  if(event.target.closest('[data-onboarding-refresh]')){await refresh();return;}
  if(event.target.closest('[data-onboarding-preview]')){await context.preview();return;}
  const target=event.target.closest('[data-onboarding-action]');if(!target||!current())return;const action=actions[Number(target.dataset.onboardingAction)];if(!canEditShop(context)||!action||!['collection','imports','media','website','settings'].includes(action.view))return;
  buttonBusy(target,true,'Opening…');setError($('[data-onboarding-error]',host),'');
  try{
   const selectedShop=context.shop.id;await context.navigate(action.view);if(context.shop?.id!==selectedShop)return;
   if(action.view==='collection'){
    if(action.productId){const data=await shopApi(context.shop,'products/'+encodeURIComponent(action.productId));if(canEditShop(context)&&context.shop?.id===selectedShop&&$('#collection-grid'))openProductEditor(data.product,context,{focusMeasurements:action.field==='measurements'});}
    else if(action.field==='add-product')openProductEditor(null,context);
    else $('#collection-grid')?.scrollIntoView({block:'start',behavior:'smooth'});
   }
   const fields={name:'#shop-settings-form [name="name"]',whatsappNumber:'#shop-settings-form [name="whatsappNumber"]','pick-logo':'#pick-logo','pick-hero':'#pick-hero'};
   const field=fields[action.field]&&$(fields[action.field]);if(field){field.scrollIntoView({block:'center',behavior:'smooth'});field.focus({preventScroll:true});}
   if(action.view==='website')$('#publication-readiness')?.scrollIntoView({block:'start',behavior:'smooth'});
  }catch(error){if(current())setError($('[data-onboarding-error]',host),error);}
  finally{if(target.isConnected)buttonBusy(target,false);}
 };
 host.addEventListener('click',click);
 return{refresh,dispose(){stopped=true;controller.abort();host.removeEventListener('click',click);}};
}
