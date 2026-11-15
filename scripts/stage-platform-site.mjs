import { cp, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const source=path.join(root,'platform/hosted');
const target=path.join(root,'workspace/sites/rdai-phone-preview-2026-11-15');
const manifest=JSON.parse(await readFile(path.join(target,'.openai/hosting.json'),'utf8'));
const next=JSON.parse(await readFile(path.join(source,'.openai/hosting.json'),'utf8'));
if(manifest.project_id!==next.project_id||!manifest.project_id)throw new Error('Refusing to replace another Site.');
const excluded=new Set(['.git','node_modules','dist','.wrangler','.sites-runtime','.vinext','.next','outputs','next-env.d.ts']);
for(const name of await readdir(source)){
  if(excluded.has(name)||/^\.env|^\.dev\.vars/.test(name)||name.endsWith('.tsbuildinfo'))continue;
  await cp(path.join(source,name),path.join(target,name),{recursive:true,filter:src=>!excluded.has(path.basename(src))&&!/^\.env|^\.dev\.vars/.test(path.basename(src))});
}
console.log(JSON.stringify({project:manifest.project_id,checkout:target,storage:['DB','BUCKET']}));
