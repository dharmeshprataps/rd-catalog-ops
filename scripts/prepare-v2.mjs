/** Package only v2 application source and web assets, never worker caches or media. */
import {cp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeRetainedManifest} from './retained-hosted-handover.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),hosted=path.join(root,'platform/hosted');
const server=path.join(hosted,'server/v2');await mkdir(server,{recursive:true});
for(const name of ['server','migrations','shared']){await rm(path.join(server,name),{recursive:true,force:true});await cp(path.join(root,'v2',name),path.join(server,name),{recursive:true});}
await writeRetainedManifest(root);
const assets=path.join(hosted,'public/v2/assets');await rm(assets,{recursive:true,force:true});await mkdir(assets,{recursive:true});await cp(path.join(root,'v2/web'),assets,{recursive:true});
const publicShared=path.join(hosted,'public/v2/shared');
await mkdir(publicShared,{recursive:true});
await cp(path.join(root,'v2/shared/shop-address.mjs'),path.join(publicShared,'shop-address.mjs'));
const shell=await readFile(path.join(root,'v2/web/index.html'),'utf8'),route=path.join(hosted,'app/v2/[[...path]]');await mkdir(route,{recursive:true});
await writeFile(path.join(route,'route.ts'),`import {shopShellPath} from '../../../server/v2/shared/shop-address.mjs';\nexport const dynamic='force-dynamic';\nconst shell=${JSON.stringify(shell).replaceAll('<','\\u003c')};\nexport function GET(request:Request){const path=new URL(request.url).pathname;if(!shopShellPath(path))return new Response('Not found',{status:404});return new Response(shell,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});}\n`);
const api=path.join(hosted,'app/api/v2/[...path]');await mkdir(api,{recursive:true});
await writeFile(path.join(api,'route.ts'),`import {env} from 'cloudflare:workers';\nimport {handleV2} from '../../../../server/v2/server/app.mjs';\nexport const dynamic='force-dynamic';\nconst dispatch=(request:Request)=>handleV2(request,env);\nexport{dispatch as GET,dispatch as HEAD,dispatch as POST,dispatch as PATCH,dispatch as DELETE};\n`);
console.log(JSON.stringify({application:'v2',database:'isolated v2_ tables',routes:'/v2 and /api/v2'}));
