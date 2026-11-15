import { env } from 'cloudflare:workers';
import { handleStorefrontRequest } from '../../../../server/storefront-bff.mjs';
import { demoCatalogue } from '../../../../server/demo-catalogue.mjs';
export const dynamic='force-dynamic';
function dispatch(request:Request){return handleStorefrontRequest(request,env,{demoCatalogue});}
export { dispatch as GET,dispatch as HEAD,dispatch as POST,dispatch as PATCH,dispatch as DELETE };
