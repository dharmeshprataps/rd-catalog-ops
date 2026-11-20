import { env } from 'cloudflare:workers';
import { handleStorefrontRequest } from '../../../../server/storefront-bff.mjs';
import { handleProspectPreview } from '../../../../server/outreach-prospects.mjs';
import { demoCatalogue } from '../../../../server/demo-catalogue.mjs';
export const dynamic='force-dynamic';
function dispatch(request:Request){return new URL(request.url).pathname.startsWith('/api/storefront/v1/previews/')?handleProspectPreview(request,env):handleStorefrontRequest(request,env,{demoCatalogue});}
export { dispatch as GET,dispatch as HEAD,dispatch as POST,dispatch as PATCH,dispatch as DELETE };
