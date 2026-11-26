import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';

test('the v2 test schema matches every deployed migration column and foreign key',async()=>{
 const fixture=new DatabaseSync(':memory:'),deployed=new DatabaseSync(':memory:');
 try{
  fixture.exec(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  const directory=new URL('../../platform/hosted/drizzle/',import.meta.url);
  for(const name of(await readdir(directory)).filter(n=>n.endsWith('.sql')).sort())deployed.exec(await readFile(new URL(name,directory),'utf8'));
  const names=db=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name").all().map(r=>r.name);
  assert.deepEqual(names(fixture),names(deployed));
  for(const name of names(fixture)){
   assert.deepEqual(fixture.prepare(`PRAGMA table_info(${name})`).all(),deployed.prepare(`PRAGMA table_info(${name})`).all(),name+' columns');
   const keys=db=>db.prepare(`PRAGMA foreign_key_list(${name})`).all().map(({id,seq,...key})=>key).sort((a,b)=>a.from.localeCompare(b.from));
   assert.deepEqual(keys(fixture),keys(deployed),name+' foreign keys');
  }
 }finally{fixture.close();deployed.close();}
});
