import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,readFile,rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
const execute=promisify(execFile);
async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'rdai-fixed-platform-'));t.after(()=>rm(root,{recursive:true,force:true}));
 for(const name of ['scripts','preview','platform/seller','platform/backend'])await mkdir(path.join(root,name),{recursive:true});
 await writeFile(path.join(root,'scripts/prepare-platform.mjs'),await readFile(new URL('../scripts/prepare-platform.mjs',import.meta.url)));
 for(const filename of ['app.js','styles.css','index.html','contract.js','metrics.js'])await writeFile(path.join(root,'preview',filename),filename==='index.html'?'<html><body>Fixed storefront<a class="seller-signin" href="/seller">Seller sign in</a></body></html>':`/* fixed ${filename} */`);
 for(const filename of ['app.js','styles.css','index.html','insights.js','insights.css','recovery.js','account-recovery.html'])await writeFile(path.join(root,'platform/seller',filename),filename==='index.html'?'<html><body>Fixed seller workspace</body></html>':`/* fixed ${filename} */`);
 await writeFile(path.join(root,'platform/backend/service.mjs'),'export const backend = true;');
 const prepare=()=>execute(process.execPath,[path.join(root,'scripts/prepare-platform.mjs')],{cwd:root});
 return{root,prepare,hosted:path.join(root,'platform/hosted')};
}
test('a fixed server-first application prepares without any Instagram batch or sample data',async t=>{
 const f=await fixture(t);const result=JSON.parse((await f.prepare()).stdout);assert.equal(result.fixedStorefront,true);assert.equal(result.sampleProducts,0);
 assert.match(await readFile(path.join(f.hosted,'server/demo-catalogue.mjs'),'utf8'),/demoCatalogue = null/);
 assert.match(await readFile(path.join(f.hosted,'app/s/[slug]/route.ts'),'utf8'),/Fixed storefront/);
 assert.equal(await readFile(path.join(f.hosted,'app/seller/[slug]/route.ts'),'utf8'),await readFile(path.join(f.hosted,'app/seller/route.ts'),'utf8'));
 assert.match(await readFile(path.join(f.hosted,'app/preview/[token]/route.ts'),'utf8'),/Fixed storefront/);
 assert.doesNotMatch(await readFile(path.join(f.hosted,'app/preview/[token]/route.ts'),'utf8'),/seller-signin/);
 assert.match(await readFile(path.join(f.hosted,'app/route.ts'),'utf8'),/seller-signin/);
 await assert.rejects(readFile(path.join(f.hosted,'public/catalogue.json')),error=>error.code==='ENOENT');
 assert.match(await readFile(path.join(f.hosted,'public/contract.js'),'utf8'),/fixed contract/);
 assert.match(await readFile(path.join(f.hosted,'public/metrics.js'),'utf8'),/fixed metrics/);
 assert.match(await readFile(path.join(f.hosted,'public/seller/insights.js'),'utf8'),/fixed insights/);
});
test('changing optional demo records never generates or changes the storefront structure',async t=>{
 const f=await fixture(t);await f.prepare();
 const files=['app/route.ts','app/s/[slug]/route.ts','app/preview/[token]/route.ts','app/seller/route.ts','app/seller/[slug]/route.ts','public/app.js','public/styles.css','public/contract.js','public/metrics.js','public/seller/insights.js','public/seller/insights.css'];
 const snapshot=()=>Promise.all(files.map(file=>readFile(path.join(f.hosted,file),'utf8')));const before=await snapshot();
 const sample=path.join(f.root,'workspace/sites/approved-sample-assets/dist');await mkdir(sample,{recursive:true});
 await writeFile(path.join(sample,'.preview-build.json'),JSON.stringify({batchId:'prateekandchander-pipeline-proof-2026-11-14'}));
 await writeFile(path.join(sample,'catalogue.json'),JSON.stringify({seller:{name:'Different backend data'},products:[{id:'one',title:'Record only',photos:[],reels:[]}]}));
 await f.prepare();assert.deepEqual(await snapshot(),before);
 assert.match(await readFile(path.join(f.hosted,'server/demo-catalogue.mjs'),'utf8'),/Different backend data/);
 await assert.rejects(readFile(path.join(f.hosted,'public/catalogue.json')),error=>error.code==='ENOENT');
});
