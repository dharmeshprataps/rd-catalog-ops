#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const run=(command,args,cwd)=>new Promise((resolve,reject)=>{const child=spawn(command,args,{cwd,stdio:'inherit',shell:false});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error(`Build step failed (${code}).`)));});
await run(process.execPath,[path.join(root,'scripts/prepare-platform.mjs')],root);
await run(process.execPath,[path.join(root,'scripts/prepare-v2.mjs')],root);
await run(process.platform==='win32'?'npm.cmd':'npm',['run','build'],path.join(root,'platform/hosted'));
