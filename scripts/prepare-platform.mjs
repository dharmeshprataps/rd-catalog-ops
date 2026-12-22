import { cp, mkdir, readFile, writeFile, lstat, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const hosted = path.join(root, 'platform/hosted');
const publicRoot = path.join(hosted, 'public');
await mkdir(path.join(publicRoot, 'seller'), { recursive: true });
await mkdir(path.join(hosted, 'server'), { recursive: true });
for (const name of ['app.js', 'styles.css', 'index.html', 'contract.js', 'metrics.js']) {
  await cp(path.join(root, 'preview', name), path.join(publicRoot, name));
}
for (const name of ['app.js', 'styles.css', 'index.html', 'insights.js', 'insights.css', 'recovery.js']) {
  await cp(path.join(root, 'platform/seller', name), path.join(publicRoot, 'seller', name));
}
await cp(path.join(root,'platform/seller/account-recovery.html'),path.join(publicRoot,'account-recovery.html'));
for (const name of await readdir(path.join(root, 'platform/backend'))) {
  if (name.endsWith('.mjs')) await cp(path.join(root, 'platform/backend', name), path.join(hosted, 'server', name));
}
// The application build never needs a seller batch. An optional, explicitly
// read-only demo fixture is served by the BFF, not embedded in a storefront.
const sample = path.join(root, 'workspace/sites/approved-sample-assets/dist');
let catalogue=null;
try {
  const marker=JSON.parse(await readFile(path.join(sample,'.preview-build.json'),'utf8'));
  if(!JSON.stringify(marker).includes('prateekandchander-pipeline-proof-2026-11-14'))throw new Error('Unexpected sample export');
  catalogue=JSON.parse(await readFile(path.join(sample,'catalogue.json'),'utf8'));
  // User-requested display name for this retained sample. Other shop brands
  // continue to come from their own backend records, never from the renderer.
  if (String(catalogue.seller?.handle||'').replace(/^@/,'').toLowerCase()==='prateekandchander') {
    catalogue.seller.name='Prateek & Chander';
    // Temporary public enquiry destination explicitly supplied by the user.
    catalogue.seller.whatsappNumber='919454882288';
  }
} catch(error) { if(error.code!=='ENOENT')throw error; }
await rm(path.join(publicRoot,'catalogue.json'),{force:true});
await writeFile(path.join(hosted,'server/demo-catalogue.mjs'),`// Optional backend demonstration fixture, never a live shop.\nexport const demoCatalogue = ${JSON.stringify(catalogue).replaceAll('<','\\u003c')};\n`);
await mkdir(path.join(publicRoot, 'media'), { recursive: true });
const files = new Set((catalogue?.products||[]).flatMap(p => [...p.photos, ...p.reels].map(m => m.filename).filter(Boolean)));
for (const name of files) {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new Error('Invalid public asset');
  const src = path.join(sample, 'media', name);
  if (!(await lstat(src)).isFile() || (await lstat(src)).isSymbolicLink()) throw new Error('Invalid sample asset');
  await cp(src, path.join(publicRoot, 'media', name));
}
// HTML routes use the original document shells without React rewriting or hydration.
const shell = async (routePath, relativeHtml, prospect = false) => {
  let html = await readFile(path.join(publicRoot, relativeHtml), 'utf8');
  // The shared preview has no seller entry point, even before JavaScript starts.
  if (prospect) html = html.replace(/<a\b[^>]*class="seller-signin"[^>]*>[\s\S]*?<\/a>/g, '');
  const dir = path.join(hosted, 'app', routePath);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'route.ts'), `export const dynamic = 'force-dynamic';\nconst html = ${JSON.stringify(html).replaceAll('<', '\\u003c')};\nexport function GET() { return new Response(html, {headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}}); }\n`);
};
await shell('', 'index.html');
await shell('seller', 'seller/index.html');
await shell('seller/[slug]', 'seller/index.html');
await shell('s/[slug]', 'index.html');
await shell('preview/[token]', 'index.html', true);
await rm(path.join(publicRoot, 'index.html'));
await rm(path.join(publicRoot, 'seller/index.html'));
console.log(JSON.stringify({ hosted, fixedStorefront:true, sampleProducts: catalogue?.products.length||0, sampleFiles: files.size }));
