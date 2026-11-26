/** Shared v2 request and database primitives. All API failures are bounded data. */
export class HttpError extends Error {
  constructor(status,message,code='request_failed'){super(message);this.name='HttpError';this.status=status;this.code=code;}
}
export const fail=(status,message,code)=>{throw new HttpError(status,message,code);};
export const uuid=()=>crypto.randomUUID();
export const epoch=(options={})=>Number(typeof options.now==='function'?options.now():options.now??Date.now());
export const nowIso=(options={})=>new Date(typeof options==='number'?options:epoch(options)).toISOString();
export const first=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).first();
export const all=async(env,sql,...values)=>(await env.DB.prepare(sql).bind(...values).all()).results||[];
export const run=(env,sql,...values)=>env.DB.prepare(sql).bind(...values).run();
export const changed=value=>Number(value?.meta?.changes??0);
export const hex=bytes=>Array.from(new Uint8Array(bytes),value=>value.toString(16).padStart(2,'0')).join('');
export const sha256=async value=>hex(await crypto.subtle.digest('SHA-256',typeof value==='string'?new TextEncoder().encode(value):value));
export function json(data,status=200,headers={}){
  const result=new Headers({'content-type':'application/json; charset=utf-8','cache-control':'private, no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'});
  for(const [key,value]of new Headers(headers))result.set(key,value);
  return new Response(JSON.stringify(data),{status,headers:result});
}
export function errorResponse(error){return json({error:{code:error instanceof HttpError?error.code:'temporarily_unavailable',message:error instanceof HttpError?error.message:'The service is temporarily unavailable. Please try again.'}},error instanceof HttpError?error.status:503);}
export function strictObject(value,allowed){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!allowed.includes(key)))fail(400,'Send only supported fields.','invalid_fields');
  return value;
}
export function textField(value,name,{min=0,max=2000,trim=true}={}){
  if(typeof value!=='string')fail(400,`Enter a valid ${name}.`,'invalid_field');
  const text=trim?value.trim():value;
  if(text.length<min||text.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))fail(400,`Enter a valid ${name}.`,'invalid_field');
  return text;
}
export function sameOrigin(request){
  if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site')fail(403,'Use this website to make changes.','wrong_origin');
}
export async function readJson(request,max=65536){
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))fail(415,'Send JSON for this request.','unsupported_content_type');
  const declared=request.headers.get('content-length');if(declared&&(!/^\d+$/.test(declared)||Number(declared)>max))fail(413,'This request is too large.','request_too_large');
  const reader=request.body?.getReader();if(!reader)fail(400,'Enter the required information.','invalid_json');
  const chunks=[];let length=0;
  try{for(;;){const{done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>max){await reader.cancel();fail(413,'This request is too large.','request_too_large');}chunks.push(value);}}finally{reader.releaseLock();}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{fail(400,'The request contains invalid JSON.','invalid_json');}
}
export function validId(value){return typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);}
export function parseCookie(request,name){
  const raw=request.headers.get('cookie')||'';if(raw.length>8192)return null;
  const values=raw.split(';').map(value=>value.trim()).filter(value=>value.startsWith(name+'=')).map(value=>value.slice(name.length+1));
  return values.length===1?values[0]:null;
}
