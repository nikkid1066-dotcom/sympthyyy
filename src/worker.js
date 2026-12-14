// Cloudflare Workers entry. Static pages come from ./public (Workers static assets);
// this Worker handles /api/* and serves apology.html for /a/<id> links.
import { createApi, SECURITY_HEADERS } from './app.js';

let api = null;
let apiFor = null;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      if (!api || apiFor !== env) {
        try {
          api = createApi({ db: env.DB, secret: env.SERVER_SECRET, adminToken: env.ADMIN_TOKEN, env, secureCookies: true });
          apiFor = env;
        } catch {
          // Most likely SERVER_SECRET has not been added yet (Worker → Settings → Variables and Secrets).
          return new Response(JSON.stringify({ error: 'Sympathy is still being set up. Please try again in a few minutes.' }), {
            status: 503, headers: { 'Content-Type': 'application/json', ...SECURITY_HEADERS },
          });
        }
      }
      return api(request, { ip: request.headers.get('CF-Connecting-IP') || '' });
    }
    if (/^\/a\/[\w-]+\/?$/.test(url.pathname)) {
      const page = await env.ASSETS.fetch(new Request(new URL('/apology', url), request));
      const res = new Response(page.body, page);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
      return res;
    }
    return env.ASSETS.fetch(request);
  },
};
