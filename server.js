// Run Sympathy locally with Node.js 22.5+ (no Cloudflare needed): npm start
process.removeAllListeners('warning'); // hide node:sqlite's "experimental" notice
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createApi, SECURITY_HEADERS } from './src/app.js';
import { openLocalD1 } from './src/node-d1.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(root, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function loadEnv() {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function pageFor(pathname) {
  if (pathname === '/') return 'index.html';
  if (/^\/a\/[\w-]+\/?$/.test(pathname)) return 'apology.html';
  const clean = pathname.replace(/\/+$/, '');
  if (['/admin', '/privacy'].includes(clean)) return `${clean.slice(1)}.html`;
  const rel = path.normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
  if (rel.startsWith('..') || rel.startsWith('_')) return null;
  return rel;
}

export function createNodeServer(opts = {}) {
  const env = opts.env || process.env;
  const api = createApi({
    db: opts.db || openLocalD1(env.DB_FILE || path.join(root, 'data', 'sympathy.db')),
    secret: opts.secret ?? env.SERVER_SECRET,
    adminToken: opts.adminToken ?? env.ADMIN_TOKEN,
    env,
    screenAI: opts.screenAI,
    aiRequired: opts.aiRequired,
    secureCookies: env.NODE_ENV === 'production',
  });
  const trustProxy = !!env.TRUST_PROXY;

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req);
        const request = new Request(url, { method: req.method, headers: req.headers, body, duplex: 'half' });
        const ip = (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress;
        const response = await api(request, { ip });
        const headers = {};
        response.headers.forEach((v, k) => { if (k !== 'set-cookie') headers[k] = v; });
        const cookies = response.headers.getSetCookie();
        if (cookies.length) headers['set-cookie'] = cookies;
        res.writeHead(response.status, headers);
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      const rel = pageFor(url.pathname);
      const file = rel && path.join(pub, rel);
      if (!file || !file.startsWith(pub) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404, { 'Content-Type': TYPES['.html'], ...SECURITY_HEADERS });
        fs.createReadStream(path.join(pub, '404.html')).pipe(res);
        return;
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
      fs.createReadStream(file).pipe(res);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Something went wrong.');
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  loadEnv();
  const port = Number(process.env.PORT || 3000);
  createNodeServer().listen(port, () => {
    console.log(`Sympathy is running at http://localhost:${port}`);
    console.log(process.env.ADMIN_TOKEN ? `Admin area: http://localhost:${port}/admin` : 'Set ADMIN_TOKEN in .env to enable the admin area.');
    console.log(process.env.MODERATION_AI_URL ? `AI screening: ${process.env.MODERATION_AI_URL}` : 'AI screening: off (rule-based screening only). See moderation/README.md.');
  });
}
