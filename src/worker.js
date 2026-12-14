// Cloudflare Workers entry. Static pages come from ./public (Workers static assets);
// this Worker handles /api/* and serves apology.html for /a/<id> links.
import { createApi, SECURITY_HEADERS } from './app.js';

let api = null;
let apiFor = null;

export default {
  async fetch(request, env) {
    if (!api || apiFor !== env) {
      api = createApi({ db: env.DB, secret: env.SERVER_SECRET, adminToken: env.ADMIN_TOKEN, env, secureCookies: true });
      apiFor = env;
    }
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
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
