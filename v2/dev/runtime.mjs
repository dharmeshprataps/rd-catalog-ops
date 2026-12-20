/** Local persistent adapters for the same standard Request application used on D1/R2. */
import {DatabaseSync} from 'node:sqlite';
import {mkdir,readFile,writeFile,stat} from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';

export async function localRuntime(directory){
 await mkdir(directory,{recursive:true,mode:0o700});
 const database=new DatabaseSync(path.join(directory,'catalogue.sqlite'));database.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
 if(!database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='v2_accounts'").get()){
  database.exec('BEGIN IMMEDIATE');try{database.exec(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));database.exec('COMMIT');}catch(error){database.exec('ROLLBACK');database.close();throw error;}
 }
 // Additive local upgrade matching hosted migration 0012. Existing originals,
 // accounts and products stay intact when an earlier workspace is reopened.
 if(!database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='v2_product_measurements'").get()){
  database.exec('BEGIN IMMEDIATE');try{database.exec("CREATE TABLE v2_product_measurements (product_id text PRIMARY KEY NOT NULL, data_json text NOT NULL, updated_at text NOT NULL, FOREIGN KEY(product_id) REFERENCES v2_products(id) ON UPDATE no action ON DELETE cascade)");database.exec('COMMIT');}catch(error){database.exec('ROLLBACK');database.close();throw error;}
 }
 // Additive photo descriptions match hosted migration 0013. Old source/import
 // inserts omit the column and retain the empty-string default.
 if(!database.prepare('PRAGMA table_info(v2_product_media)').all().some(column=>column.name==='alt_text')){
  database.exec('BEGIN IMMEDIATE');try{if(!database.prepare('PRAGMA table_info(v2_product_media)').all().some(column=>column.name==='alt_text'))database.exec("ALTER TABLE v2_product_media ADD alt_text text DEFAULT '' NOT NULL");database.exec('COMMIT');}catch(error){database.exec('ROLLBACK');database.close();throw error;}
 }
 const DB={prepare(sql){let args=[];const statement={bind(...values){args=values;return statement;},async first(){return database.prepare(sql).get(...args)||null;},async all(){return{results:database.prepare(sql).all(...args)};},async run(){return statement.sync();},sync(){return{meta:{changes:database.prepare(sql).run(...args).changes}};}};return statement;},async batch(statements){database.exec('BEGIN IMMEDIATE');try{const results=statements.map(statement=>statement.sync());database.exec('COMMIT');return results;}catch(error){database.exec('ROLLBACK');throw error;}}};
 const objectRoot=path.join(directory,'objects');await mkdir(objectRoot,{recursive:true,mode:0o700});
 const objectPath=key=>{if(!/^v2\/[a-f0-9-]{36}\/assets\/[a-f0-9]{64}$/.test(key))throw Error('Unsupported local object key');return path.join(objectRoot,...key.split('/'));};
 const BUCKET={async put(key,data,{httpMetadata}={}){const file=objectPath(key),bytes=Buffer.from(data);await mkdir(path.dirname(file),{recursive:true,mode:0o700});try{await writeFile(file,bytes,{mode:0o600,flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;const before=await readFile(file);if(!before.equals(bytes))throw Error('Immutable object conflict');}await writeFile(file+'.json',JSON.stringify(httpMetadata||{}),{mode:0o600});},async get(key,options={}){let bytes;try{bytes=await readFile(objectPath(key));}catch(error){if(error.code==='ENOENT')return null;throw error;}if(options.range)bytes=bytes.subarray(options.range.offset,options.range.offset+options.range.length);return{body:new Uint8Array(bytes),async arrayBuffer(){return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);}};}};
 const secretPath=path.join(directory,'operator.secret');let secret;try{secret=(await readFile(secretPath,'utf8')).trim();}catch(error){if(error.code!=='ENOENT')throw error;secret=randomBytes(48).toString('base64url');await writeFile(secretPath,secret,{mode:0o600,flag:'wx'});}
 return{DB,BUCKET,CATALOG_V2_WORKER_SECRET:secret,close:()=>database.close()};
}
