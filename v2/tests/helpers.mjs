import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {handleAuthRequest} from '../server/auth.mjs';

export const origin='https://catalog-v2.example';
export const password='a simple seller password';
export const secret='v2-fixture-private-operator-secret-that-is-longer-than-48-characters';
export async function fixture(t){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');db.exec(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));t.after(()=>db.close());
 let time=Date.parse('2026-11-26T10:00:00Z');
 const DB={prepare(sql){let values=[];const prepared=db.prepare(sql),statement={sql,bind(...args){values=args;return statement;},async first(column){const value=prepared.get(...values)||null;return column?value?.[column]??null:value;},async all(){return{results:prepared.all(...values)};},sync(){const result=prepared.run(...values);return{success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};},async run(){return statement.sync();}};return statement;},async batch(statements){db.exec('BEGIN IMMEDIATE');try{const result=statements.map(statement=>statement.sync());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}},async exec(sql){db.exec(sql);return{count:1,duration:0};}};
 const objects=new Map(),bucket={failPut:false,async put(key,value,options={}){if(bucket.failPut)throw Error('Simulated bucket failure');const bytes=typeof value==='string'?new TextEncoder().encode(value):value instanceof ArrayBuffer?new Uint8Array(value):ArrayBuffer.isView(value)?new Uint8Array(value):new Uint8Array(await new Response(value).arrayBuffer());objects.set(key,{bytes:new Uint8Array(bytes),httpMetadata:options.httpMetadata||{}});return{key};},async get(key,options={}){const entry=objects.get(key);if(!entry)return null;let bytes=new Uint8Array(entry.bytes);if(options.range){const start=options.range.offset??0,length=options.range.length??bytes.length-start;bytes=bytes.slice(start,start+length);}return{key,size:entry.bytes.length,body:bytes,httpMetadata:entry.httpMetadata,etag:'fixture-etag',async arrayBuffer(){return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);},writeHttpMetadata(headers){if(entry.httpMetadata.contentType)headers.set('content-type',entry.httpMetadata.contentType);}};},async head(key){const value=objects.get(key);return value?{key,size:value.bytes.length,httpMetadata:value.httpMetadata}:null;},async delete(keys){for(const key of Array.isArray(keys)?keys:[keys])objects.delete(key);}};
 const env={DB,BUCKET:bucket,CATALOG_V2_WORKER_SECRET:secret},options={now:()=>time};
 const request=(path,{method='GET',data,headers={},cookie='',requestOrigin=origin,body}={})=>{const h=new Headers(headers);if(cookie)h.set('cookie',cookie);if(!['GET','HEAD'].includes(method)){if(requestOrigin!==null)h.set('origin',requestOrigin);if(data!==undefined)h.set('content-type','application/json');}return new Request(origin+(path.startsWith('/')?path:'/api/v2/'+path),{method,headers:h,...body!==undefined?{body}:data!==undefined?{body:JSON.stringify(data)}:{}});};
 const call=(path,parameters)=>handleAuthRequest(request(path,parameters),env,options);
 const cookies=response=>response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
 const signup=(email='seller@example.test',extra={})=>call('auth/signup',{method:'POST',data:{email,password,...extra}});
 return{db,DB,env,objects,bucket,request,call,cookies,signup,options,now:()=>time,setTime:value=>{time=value;}};
}
export function mergeCookies(...headers){const values=new Map();for(const header of headers)for(const value of header.split(';')){const index=value.indexOf('=');if(index<1)continue;const name=value.slice(0,index).trim(),content=value.slice(index+1);if(content)values.set(name,content);else values.delete(name);}return [...values].map(([name,value])=>`${name}=${value}`).join('; ');}

export function seedCapacity(f,{assets=1000,products=500}={}){
 const stamp='2026-12-20T10:00:00.000Z',assetIds=[],productIds=[];
 const insertAsset=f.db.prepare("INSERT INTO v2_assets(id,shop_id,object_key,sha256,kind,mime_type,byte_size,provenance,validation_status,created_at) VALUES(?,?,?,?,?,?,100,'seller_upload','ready',?)"),insertProduct=f.db.prepare('INSERT INTO v2_products(id,shop_id,title,status,created_at,updated_at) VALUES(?,?,?,?,?,?)'),link=f.db.prepare('INSERT INTO v2_product_media(product_id,asset_id,position) VALUES(?,?,?)');
 f.db.exec('BEGIN');
 try{
  for(let index=0;index<assets;index++){
   const id=randomUUID(),digest=index.toString(16).padStart(64,'0'),video=index>=24&&index<36;
   insertAsset.run(id,f.shop.id,`v2/${f.shop.id}/assets/${digest}`,digest,video?'video':'photo',video?'video/mp4':'image/png',stamp);assetIds.push(id);
  }
  for(let index=0;index<products;index++){
   const id=randomUUID(),title=('Product '+String(index).padStart(3,'0')+' '+ 'x'.repeat(180)).slice(0,180);
   insertProduct.run(id,f.shop.id,title,index%2?'active':'draft',stamp,stamp);productIds.push(id);
   for(let position=0;position<Math.min(36,assetIds.length);position++)link.run(id,assetIds[position],position);
  }
  f.db.exec('COMMIT');
 }catch(error){f.db.exec('ROLLBACK');throw error;}
 return{assetIds,productIds};
}
