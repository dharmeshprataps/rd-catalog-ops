#!/usr/bin/env node
/** Prepare a private email-bound shop access link; never sends an email. */
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {loadBridgeSettings,validateBridgeSettings} from './mac-tryon-bridge.mjs';
export async function inviteSeller({shopSlug,email,requestId=randomUUID(),settings,fetch:fetcher=globalThis.fetch}={}){
  const config=validateBridgeSettings(settings??{});
  if(typeof shopSlug!=='string'||!/^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/.test(shopSlug)||typeof email!=='string'||email.length>254||!email.includes('@'))throw Error('Provide the shop address and invited email.');
  const body=JSON.stringify({shopSlug,email,requestId});let response;
  try{response=await fetcher(`${config.origin}/api/platform/instagram-imports/bridge/seller-invite`,{method:'POST',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(30000),headers:{authorization:`Bearer ${config.secret}`,'content-type':'application/json'},body});}catch{throw Error('The shop access service could not be reached. Retry with the same request ID.');}
  const text=await response.text();if(text.length>16384)throw Error('Invalid shop access response.');let data;try{data=JSON.parse(text);}catch{throw Error('Invalid shop access response.');}
  if(!response.ok)throw Error('The private shop access request was rejected. Check the shop, email and bridge configuration.');
  if(!/^[a-f0-9]{64}$/.test(data.inviteToken||'')||data.invite?.shopSlug!==shopSlug||data.sellerPath!==`/seller/${shopSlug}#invite=${data.inviteToken}`)throw Error('Invalid shop access response.');
  return {sellerUrl:new URL(data.sellerPath,config.origin).href,invite:data.invite,requestId};
}
export async function main(argv=process.argv.slice(2),{root=process.cwd(),log=console.log}={}){
  let shopSlug,email,requestId;for(let i=0;i<argv.length;i++){if(argv[i]==='--shop')shopSlug=argv[++i];else if(argv[i]==='--email')email=argv[++i];else if(argv[i]==='--request-id')requestId=argv[++i];else throw Error('Use --shop SHOP --email EMAIL [--request-id UUID].');}
  const result=await inviteSeller({shopSlug,email,requestId,settings:await loadBridgeSettings(root)});log(JSON.stringify(result,null,2));return result;
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)main().catch(error=>{console.error(error.message);process.exitCode=1;});
