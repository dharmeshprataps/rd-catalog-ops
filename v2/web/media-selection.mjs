/** Selection order is local to one mounted shop library; no catalogue writes. */
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const selectableMedia=asset=>Boolean(asset&&ID.test(asset.id||'')&&['photo','video'].includes(asset.kind)&&['ready','pending'].includes(asset.validationStatus));
export function mediaSelectionIssue(media){
 if(!media.length)return 'Choose at least one saved photo or video.';
 if(media.some(asset=>!selectableMedia(asset)))return 'One of these files is no longer available for a product. Review your selection.';
 if(new Set(media.map(asset=>asset.id)).size!==media.length)return 'Choose each file only once.';
 if(media.length>36||media.filter(asset=>asset.kind==='photo').length>24||media.filter(asset=>asset.kind==='video').length>12)
  return 'A product can contain up to 24 photos and 12 videos. Remove a selected file before adding another.';
 return '';
}
export function createMediaSelection(){
 let ids=[];
 return{
  get ids(){return [...ids];},
  has(id){return ids.includes(id);},
  clear(){ids=[];},
  toggle(asset,assets){
   if(ids.includes(asset.id)){ids=ids.filter(id=>id!==asset.id);return '';}
   const lookup=new Map(assets.map(item=>[item.id,item])),next=[...ids,asset.id],issue=mediaSelectionIssue(next.map(id=>lookup.get(id)));
   if(!issue)ids=next;
   return issue;
  },
  resolve(assets){
   const lookup=new Map(assets.map(asset=>[asset.id,asset])),missing=ids.filter(id=>!selectableMedia(lookup.get(id))),media=ids.map(id=>lookup.get(id)).filter(selectableMedia);
   return{media,missing,issue:missing.length?'A selected file is no longer available. Review the remaining selection before continuing.':mediaSelectionIssue(media)};
  },
  reconcile(assets){
   const lookup=new Map(assets.map(asset=>[asset.id,asset])),previous=ids.length;
   ids=ids.filter(id=>selectableMedia(lookup.get(id)));
   return previous-ids.length;
  },
 };
}
