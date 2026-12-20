/** Seller-entered measurements remain explicit; source images never imply numbers. */
import {fail} from './core.mjs';
import {objectKeys,plain} from './theme.mjs';

export const MEASUREMENT_FIELDS = ['bust','waist','hips','blouseLength','skirtLength','dupattaLength'];
export const MEASUREMENT_LIMITS = {
 in: {bust:120,waist:120,hips:120,blouseLength:60,skirtLength:100,dupattaLength:240},
 cm: {bust:304.8,waist:304.8,hips:304.8,blouseLength:152.4,skirtLength:254,dupattaLength:609.6},
};
export function defaultMeasurements(){
 return {unit:'in',status:'unconfirmed',values:Object.fromEntries(MEASUREMENT_FIELDS.map(field=>[field,null])),notes:'',notesSource:'inferred'};
}
export function measurementData(input){
 objectKeys(input,['unit','status','values','notes','notesSource']);
 const defaults=defaultMeasurements(),unit=Object.hasOwn(input,'unit')?input.unit:defaults.unit,status=Object.hasOwn(input,'status')?input.status:defaults.status,notesSource=Object.hasOwn(input,'notesSource')?input.notesSource:defaults.notesSource;
 if(!['in','cm'].includes(unit)||!['unconfirmed','estimated','confirmed'].includes(status)||!['inferred','seller'].includes(notesSource))fail(400,'Choose supported measurement units, confirmation and note source.','invalid_measurements');
 const values=Object.hasOwn(input,'values')?input.values:defaults.values;objectKeys(values,MEASUREMENT_FIELDS);
 const saved={};
 for(const field of MEASUREMENT_FIELDS){
  const value=Object.hasOwn(values,field)?values[field]:null;
  if(value!==null&&(typeof value!=='number'||!Number.isFinite(value)||value<0.1||value>MEASUREMENT_LIMITS[unit][field]))fail(400,`Use a measurement from 0.1 to ${MEASUREMENT_LIMITS[unit][field]} ${unit}, or leave it unknown.`,'invalid_measurements');
  saved[field]=value;
 }
 // notesSource describes qualitative notes only. Numeric confirmation is the
 // separate status chosen by the authenticated seller; no inference runs here.
 const notes=plain(Object.hasOwn(input,'notes')?input.notes:defaults.notes,'measurement notes',1000);
 return {unit,status,values:saved,notes,notesSource};
}
export function measurementsView(stored){
 if(stored===null||stored===undefined)return defaultMeasurements();
 try{return measurementData(typeof stored==='string'?JSON.parse(stored):stored);}
 catch{fail(503,'The saved product measurements could not be loaded.','invalid_saved_measurements');}
}
