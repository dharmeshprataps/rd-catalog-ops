import {fileURLToPath} from 'node:url';
import {localRuntime} from './runtime.mjs';
import {createCatalogueServer} from './http.mjs';

const port=Number(process.env.V2_PORT||4192);
const runtime=await localRuntime(fileURLToPath(new URL('../../workspace/v2/local/',import.meta.url)));
const server=createCatalogueServer(runtime);
server.listen(port,'127.0.0.1',()=>console.log(`V2 local catalogue: http://localhost:${port}/v2`));
const stop=()=>server.close(()=>{runtime.close();process.exit(0);});process.once('SIGINT',stop);process.once('SIGTERM',stop);
