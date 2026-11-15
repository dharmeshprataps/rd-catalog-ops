#!/usr/bin/env node
/** Creates a private ignored bridge configuration without printing credentials. */
import { randomBytes } from 'node:crypto';
import { open, lstat, chmod } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadBridgeSettings, validateBridgeSettings } from './mac-tryon-bridge.mjs';

export async function configureMacBridge(root, origin) {
  const filename=path.join(root,'.env.bridge');
  const token=randomBytes(32).toString('hex');
  const proposed=validateBridgeSettings({TRYON_SITE_ORIGIN:origin,TRYON_BRIDGE_SECRET:token});
  const existing=await lstat(filename).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(existing){
    if(!existing.isFile()||existing.isSymbolicLink())throw new Error('Refusing a linked or non-file bridge configuration.');
    const checked=validateBridgeSettings(await loadBridgeSettings(root,'.env.bridge',{}));
    if(checked.origin!==proposed.origin)throw new Error('An existing bridge is configured for another site. It was not changed.');
    await chmod(filename,0o600);
    return{configured:true,created:false,filename,origin:checked.origin};
  }
  const file=await open(filename,'wx',0o600);
  try{await file.writeFile(`# Private Mac worker only. Never commit or upload this file.\nTRYON_SITE_ORIGIN=${proposed.origin}\nTRYON_BRIDGE_SECRET=${token}\n`);await file.sync();}finally{await file.close();}
  return{configured:true,created:true,filename,origin:proposed.origin};
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const args=process.argv.slice(2);
  if(args.length!==2||args[0]!=='--site'){console.error('Usage: node scripts/configure-mac-bridge.mjs --site https://your-site');process.exitCode=1;}
  else configureMacBridge(process.cwd(),args[1]).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error.message);process.exitCode=1;});
}
