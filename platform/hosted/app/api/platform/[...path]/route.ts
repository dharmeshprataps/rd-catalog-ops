import { env } from 'cloudflare:workers';
import { handlePlatformRequest } from '../../../../server/service.mjs';
import { handleSellerAuthRequest } from '../../../../server/seller-auth.mjs';
import { handleTryonRequest } from '../../../../server/tryon-queue.mjs';
import { handleInstagramImportRequest } from '../../../../server/instagram-jobs.mjs';
import { handleInsightsRequest } from '../../../../server/insights.mjs';

export const dynamic = 'force-dynamic';
async function dispatch(request: Request) {
  const path = new URL(request.url).pathname;
  if (path === '/api/platform/auth' || path.startsWith('/api/platform/auth/')) return handleSellerAuthRequest(request, env);
  if (['/api/platform/metrics/events', '/api/platform/insights'].includes(new URL(request.url).pathname)) return handleInsightsRequest(request, env);
  if (new URL(request.url).pathname.startsWith('/api/platform/instagram-imports')) return handleInstagramImportRequest(request, env);
  if (new URL(request.url).pathname.startsWith('/api/platform/tryon')) return handleTryonRequest(request, env);
  return handlePlatformRequest(request, env);
}
export { dispatch as GET, dispatch as HEAD, dispatch as POST, dispatch as PATCH, dispatch as DELETE };
