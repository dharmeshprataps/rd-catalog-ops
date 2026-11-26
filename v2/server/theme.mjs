/** A website's appearance is validated data, never executable markup. */
import { fail } from './core.mjs';
import { DEFAULT_THEME } from './config.mjs';
export { DEFAULT_THEME };

export const SECTION_IDS = ['hero','featured','collections','products','reels','about'];
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export function objectKeys(value,keys){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!keys.includes(key)))fail(400,'This request contains unsupported fields.','invalid_fields');
}
export function plain(value,label,max,{empty=true}={}){
  if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)||!empty&&!value.trim())fail(400,`Use a valid ${label}.`,'invalid_field');
  return value.trim();
}
export function uuidList(value,max,label='media'){
  if(!Array.isArray(value)||value.length>max||value.some(id=>!UUID.test(id||''))||new Set(value).size!==value.length)fail(400,`Use a unique list of ${label}.`,'invalid_ids');
  return [...value];
}
export function positiveVersion(value){if(!Number.isSafeInteger(value)||value<1)fail(400,'Reload the latest saved version before editing.','invalid_version');return value;}
export function themeConfig(value){
  objectKeys(value,Object.keys(DEFAULT_THEME));
  if(Object.keys(DEFAULT_THEME).some(key=>!Object.hasOwn(value,key)))fail(400,'Send the complete website appearance settings.','invalid_theme');
  if(value.schemaVersion!==1||!['boutique','editorial','minimal'].includes(value.layout)||!['rose','sand','ink','sage'].includes(value.palette)||!['serif','sans'].includes(value.font)||![1,2,3].includes(value.gridColumns)||!['contain','cover'].includes(value.imageFit)||!['portrait','square'].includes(value.imageAspect))fail(400,'Choose supported website appearance options.','invalid_theme');
  const headline=plain(value.headline,'headline',120),subheading=plain(value.subheading,'introduction',300);
  const featuredProductIds=uuidList(value.featuredProductIds,24,'featured products');
  if(!Array.isArray(value.sections)||value.sections.length!==SECTION_IDS.length)fail(400,'Include each supported website section once.','invalid_theme');
  const seen=new Set(),sections=value.sections.map(section=>{
    objectKeys(section,['id','enabled']);
    if(!SECTION_IDS.includes(section.id)||seen.has(section.id)||typeof section.enabled!=='boolean')fail(400,'Include each supported website section once.','invalid_theme');
    seen.add(section.id);return{id:section.id,enabled:section.enabled};
  });
  return {schemaVersion:1,layout:value.layout,palette:value.palette,font:value.font,gridColumns:value.gridColumns,imageFit:value.imageFit,imageAspect:value.imageAspect,headline,subheading,featuredProductIds,sections};
}
export function themeView(row){
  if(!row)return{version:1,config:structuredClone(DEFAULT_THEME)};
  let config;try{config=themeConfig(JSON.parse(row.config_json));}catch{fail(503,'The saved website settings could not be loaded.','invalid_saved_theme');}
  return{version:row.version,config};
}
