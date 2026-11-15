import { env } from 'cloudflare:workers';
import { handlePlatformRequest } from '../../../../server/service.mjs';
import { handleTryonRequest } from '../../../../server/tryon-queue.mjs';

export const dynamic = 'force-dynamic';
async function dispatch(request: Request) {
  if (new URL(request.url).pathname.startsWith('/api/platform/tryon')) return handleTryonRequest(request, env);
  return handlePlatformRequest(request, env);
}
export { dispatch as GET, dispatch as HEAD, dispatch as POST, dispatch as PATCH, dispatch as DELETE };
