/** Optional seller-authored text belongs to the product/photo association. */
import {textField} from './core.mjs';

export const PHOTO_DESCRIPTION_MAX=250;
export const photoDescription=value=>textField(value,'photo description',{max:PHOTO_DESCRIPTION_MAX});
export function photoDescriptionView(value){
 if(typeof value!=='string')return '';
 try{return photoDescription(value);}catch{return '';}
}
export function galleryMediaView(media){
 const {altText,...asset}=media;
 return asset.kind==='photo'?{...asset,altText:photoDescriptionView(altText)}:asset;
}
