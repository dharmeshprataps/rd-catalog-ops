import {createServer} from 'node:http';
import {readFile,realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {shopShellPath} from '../shared/shop-address.mjs';
import {handleV2} from '../server/app.mjs';
import {localRuntime} from './runtime.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url)),web=fileURLToPath(new URL('../web/',import.meta.url));
const port=Number(process.env.V2_PORT||4192),runtime=await localRuntime(path.join(root,'workspace/v2/local'));
const server=createServer(async(req,res)=>{try{
 if(![`localhost:${port}`,`127.0.0.1:${port}`].includes(req.headers.host)){res.writeHead(403);res.end('Use the local preview address');return;}
 const url=new URL(req.url,`http://${req.headers.host}`);let response;
 if(url.pathname.startsWith('/api/v2/')){
  let length=0;const chunks=[];for await(const chunk of req){length+=chunk.length;if(length>26*1024*1024){res.writeHead(413);res.end('Upload too large');return;}chunks.push(chunk);}
  const request=new Request(url,{method:req.method,headers:req.headers,...(!['GET','HEAD'].includes(req.method)?{body:Buffer.concat(chunks,length)}:{})});response=await handleV2(request,runtime);
 }else if(url.pathname.startsWith('/v2/assets/')){
  const name=url.pathname.slice('/v2/assets/'.length);if(!/^[a-zA-Z0-9._/-]+$/.test(name)||name.split('/').includes('..')){res.writeHead(404);res.end();return;}const file=path.join(web,name);if(await realpath(file)!==file)throw Error('Invalid asset path');const bytes=await readFile(file);response=new Response(bytes,{headers:{'content-type':name.endsWith('.mjs')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css; charset=utf-8':'application/octet-stream','cache-control':'no-store'}});
 }else if(url.pathname==='/v2/shared/shop-address.mjs'){
  response=new Response(await readFile(new URL('../shared/shop-address.mjs',import.meta.url)),{headers:{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store'}});
 }else if(shopShellPath(url.pathname)){response=new Response(await readFile(path.join(web,'index.html')),{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store'}});}
 else response=new Response('Not found',{status:404});
 const headers=Object.fromEntries([...response.headers].filter(([key])=>key!=='set-cookie'));if(response.headers.getSetCookie().length)headers['set-cookie']=response.headers.getSetCookie();res.writeHead(response.status,headers);if(req.method==='HEAD'){res.end();return;}res.end(Buffer.from(await response.arrayBuffer()));
 }catch(error){res.writeHead(error.code==='ENOENT'?404:500,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:'local_server_error',message:'The local request could not complete.'}}));console.error(error.stack);}
});
server.listen(port,'127.0.0.1',()=>console.log(`V2 local catalogue: http://localhost:${port}/v2`));
const stop=()=>server.close(()=>{runtime.close();process.exit(0);});process.once('SIGINT',stop);process.once('SIGTERM',stop);
