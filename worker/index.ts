import {
  applySecurityHeaders,
  handleEdgeApiRequest,
  handleEdgeScheduled
} from '../server/cloudflare/edgeRouter.js';
import { resolveBrandOrigin } from '../server/config/brand.js';
import { getCanonicalHostRedirect, rewriteSpaHtmlForRoute } from '../server/cloudflare/seoHtml.js';
import type { EdgeEnv } from '../server/types.js';

interface WorkerEnv extends EdgeEnv {
  ASSETS?: {
    fetch(request: Request): Promise<Response>;
  };
}

function isBackendPath(pathname: string): boolean {
  return (
    pathname.startsWith('/api/') ||
    pathname === '/mcp' ||
    pathname.startsWith('/.well-known/oauth-') ||
    pathname === '/.well-known/openid-configuration' ||
    pathname === '/oauth/authorize' ||
    pathname === '/oauth/register' ||
    pathname === '/oauth/token' ||
    pathname === '/oauth/revoke' ||
    pathname === '/s' ||
    pathname.startsWith('/s/') ||
    pathname === '/p' ||
    pathname === '/tracker.js'
  );
}

export default {
  async fetch(
    request: Request & { cf?: { country?: string } },
    env: WorkerEnv
  ): Promise<Response> {
    const url = new URL(request.url);
    if (isBackendPath(url.pathname)) {
      return handleEdgeApiRequest(request, env);
    }

    const canonicalOrigin = resolveBrandOrigin(env);
    // 301 redirect www.<host> -> https://<host> for page requests.
    if (request.method === 'GET' || request.method === 'HEAD') {
      const hostRedirect = getCanonicalHostRedirect(request.url, canonicalOrigin);
      if (hostRedirect) {
        const redirectHeaders = new Headers({ Location: hostRedirect });
        applySecurityHeaders(redirectHeaders, true);
        return new Response(null, { status: 301, headers: redirectHeaders });
      }
    }

    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      const headers = new Headers(assetRes.headers);
      applySecurityHeaders(headers, url.protocol === 'https:');

      const contentType = headers.get('content-type') || '';
      if (
        (request.method === 'GET' || request.method === 'HEAD') &&
        assetRes.status === 200 &&
        contentType.includes('text/html')
      ) {
        const rawHtml = await assetRes.text();
        const { html, meta } = rewriteSpaHtmlForRoute(rawHtml, url.pathname, canonicalOrigin);
        if (!meta.indexable) {
          headers.set('X-Robots-Tag', 'noindex, nofollow');
        }
        headers.delete('content-length');
        return new Response(request.method === 'HEAD' ? null : html, {
          status: assetRes.status,
          statusText: assetRes.statusText,
          headers
        });
      }

      return new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers
      });
    }

    const fallbackHeaders = new Headers({ 'Content-Type': 'text/plain; charset=utf-8' });
    applySecurityHeaders(fallbackHeaders, url.protocol === 'https:');
    return new Response('Voution Edge Worker active. Static assets not bound.', {
      status: 200,
      headers: fallbackHeaders
    });
  },

  async scheduled(_event: unknown, env: WorkerEnv): Promise<void> {
    if (env.ENABLE_WORKER_CRON !== 'true') {
      return;
    }
    await handleEdgeScheduled(env);
  }
};
