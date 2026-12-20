import handler from "vinext/server/fetch-handler";
import { runWithConnectorBinding } from "../lib/connector-context";
import type { ConnectorBinding } from "../lib/connector-contract.mjs";
import { handlePlatformRequest } from '../server/service.mjs';
import { handleSellerAuthRequest } from '../server/seller-auth.mjs';
import { handleTryonRequest } from '../server/tryon-queue.mjs';
import { handleInstagramImportRequest } from '../server/instagram-jobs.mjs';
import { handleStorefrontRequest } from '../server/storefront-bff.mjs';
import { handleProspectPreview } from '../server/outreach-prospects.mjs';
import { handleInsightsRequest } from '../server/insights.mjs';
import { demoCatalogue } from '../server/demo-catalogue.mjs';
import { handleV2 } from '../server/v2/server/app.mjs';
import { publishedEntry } from '../server/v2/server/catalogue-entry.mjs';
import { requireOperator } from '../server/v2/server/jobs.mjs';
import { errorResponse } from '../server/v2/server/core.mjs';
import { handleRetainedHandover } from '../server/v2/migrations/retained-hosted.mjs';
import { retainedManifest } from '../server/v2/retained-manifest.mjs';

const worker = {
  fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext<{ CONNECTORS?: ConnectorBinding }>) {
    let binding = ctx.props?.CONNECTORS;
    // Local preview emulates the same request-scoped capability. This branch and
    // the auxiliary service binding are absent from production builds.
    if (import.meta.env.DEV && !binding && env.CONNECTORS) {
      const preview = env.CONNECTORS;
      const expiresAt = Date.now() + 60_000;
      binding = {
        async getContext() {
          if (Date.now() >= expiresAt) return { status: "request_context_expired" };
          return preview.getContext?.() ?? { status: "binding_unavailable" };
        },
        async invoke(connectorId, actionName, args) {
          if (Date.now() >= expiresAt) {
            return { status: "request_context_expired", message: "This request has expired. Please try again." };
          }
          return preview.invoke(connectorId, actionName, args);
        },
      };
    }
    return runWithConnectorBinding(binding, async () => {
      const path = new URL(request.url).pathname;
      if (path === '/' && ['GET', 'HEAD'].includes(request.method) && retainedManifest) {
        try {
          const entry = await publishedEntry(env, retainedManifest.shopId);
          if (entry) return entry;
        } catch (error) { return errorResponse(error); }
      }
      if (path === '/api/v2/operator/retained-handover' && request.method === 'POST') {
        try {
          await requireOperator(request, env);
          return await handleRetainedHandover(request, env, retainedManifest);
        } catch (error) { return errorResponse(error); }
      }
      if (path === '/api/v2' || path.startsWith('/api/v2/')) return handleV2(request, env);
      // These bounded standard Request handlers own their upload parsing. Do not
      // feed video multipart bodies through React's progressive-action parser.
      if (path.startsWith('/api/storefront/v1/previews/')) return handleProspectPreview(request, env);
      if (path.startsWith('/api/storefront/')) return handleStorefrontRequest(request, env, { demoCatalogue });
      if (path === '/api/platform/auth' || path.startsWith('/api/platform/auth/')) return handleSellerAuthRequest(request, env);
      if (path === '/api/platform/metrics/events' || path === '/api/platform/insights') return handleInsightsRequest(request, env);
      if (path.startsWith('/api/platform/instagram-imports')) return handleInstagramImportRequest(request, env);
      if (path.startsWith('/api/platform/tryon')) return handleTryonRequest(request, env);
      if (path.startsWith('/api/platform/')) return handlePlatformRequest(request, env);
      return handler.fetch(request, env, ctx);
    });
  },
};

export default worker;
