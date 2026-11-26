import {env} from 'cloudflare:workers';
import {handleV2} from '../../../../server/v2/server/app.mjs';
export const dynamic='force-dynamic';
const dispatch=(request:Request)=>handleV2(request,env);
export{dispatch as GET,dispatch as HEAD,dispatch as POST,dispatch as PATCH,dispatch as DELETE};
