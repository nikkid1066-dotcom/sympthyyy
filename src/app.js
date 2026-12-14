// Sympathy's API. Written against the Fetch API (Request -> Response) and the
// Cloudflare D1 database interface, so it runs unchanged on Cloudflare Workers
// (src/worker.js) and on Node.js (server.js, using src/node-d1.js).
import { makeHasher, randomId } from './privacy.js';
import { screenText, CATEGORIES } from './moderation/rules.js';
import { screenWithAI, aiConfig } from './moderation/ai.js';
import { schemaStatements } from './schema.js';

export const LIMITS = {
  commentMax: 1000,
  commentMin: 2,
  apologyMax: 2000,
  apologyMin: 10,
  maxDepth: 3, // a comment, a reply, and a reply to that reply
  reportsToHide: 3, // unique reports before a comment is hidden pending review
  strikeWindowMs: 24 * 3600e3,
  strikePointsToBlock: 6,
  autoBlockMs: 24 * 3600e3,
};

export const REACTIONS = ['❤️', '🫂', '🥺', '🕊️', '🫶'];
const REPORT_REASONS = {
  unkind: 'Unkind or hurtful',
  hate: 'Hate speech',
  harassment: 'Harassment or bullying',
  threat: 'Threat or violence',
  spam: 'Spam or advertising',
  personal_info: 'Shares personal information',
  sexual: 'Sexual or exploitative',
  self_harm: 'Someone may be at risk',
  other: 'Something else',
};
export const LABELS = [
  'A Stranger', 'Another Soul', 'Someone Who Understands', 'A Quiet Friend', 'A Kind Passerby',
  'A Fellow Traveler', 'Someone Who Has Been There', 'A Gentle Voice', 'A Listening Heart',
  'Someone Far Away', 'A Hopeful Stranger', 'A Kindred Spirit', 'Someone Who Cares',
  'A Soft Voice', 'A Late-Night Reader', 'A Warm Stranger', 'Someone Nearby', 'A Patient Soul',
  'A Fellow Human', 'Someone Who Remembers',
];

export const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'interest-cohort=()',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * opts: { db (D1-like), secret, adminToken, env (for AI settings), screenAI, aiRequired, secureCookies, now }
 * Returns handle(request, { ip }) -> Promise<Response|null>; null means "not an API route".
 */
export function createApi(opts) {
  const secret = opts.secret;
  if (!secret || secret.length < 16) throw new Error('Set SERVER_SECRET to a long random string (16+ characters).');
  const db = opts.db;
  const env = opts.env || {};
  const adminToken = opts.adminToken || '';
  const hash = makeHasher(secret);
  const now = opts.now || (() => Date.now());
  const ai = aiConfig(env);
  const screenAI = opts.screenAI || ((text) => screenWithAI(text, ai));
  const aiRequired = opts.aiRequired ?? env.MODERATION_AI_REQUIRED === '1';
  const secureCookies = opts.secureCookies ?? false;

  // ---------- db helpers ----------
  const one = (sql, ...a) => db.prepare(sql).bind(...a).first();
  const all = async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results;
  const run = (sql, ...a) => db.prepare(sql).bind(...a).run();

  let schemaReady = null;
  function ensureSchema() {
    schemaReady ??= db.batch(schemaStatements().map((s) => db.prepare(s))).catch((e) => {
      schemaReady = null;
      throw e;
    });
    return schemaReady;
  }

  async function maybePrune() {
    if (Math.random() > 0.02) return;
    const t = now();
    await db.batch([
      db.prepare('DELETE FROM hits WHERE at < ?').bind(t - 24 * 3600e3),
      db.prepare('DELETE FROM strikes WHERE created_at < ?').bind(t - 7 * 24 * 3600e3),
      db.prepare('DELETE FROM blocks WHERE expires_at < ?').bind(t),
    ]);
  }

  // Sliding-window limiter stored in the database (works across Worker instances). Keys are hashes, never IPs.
  async function limited(key, max, windowMs) {
    const t = now();
    const { n } = await one('SELECT COUNT(*) AS n FROM hits WHERE key = ? AND at > ?', key, t - windowMs);
    if (n >= max) return true;
    await run('INSERT INTO hits (key, at) VALUES (?, ?)', key, t);
    return false;
  }

  // ---------- http helpers ----------
  function json(data, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...extraHeaders },
    });
  }
  function cookie(name, value, maxAgeSec) {
    const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
    if (secureCookies) parts.push('Secure');
    return parts.join('; ');
  }
  function parseCookies(header) {
    const out = {};
    for (const part of (header || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) {
        try {
          out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
        } catch {
          /* ignore malformed cookie */
        }
      }
    }
    return out;
  }
  async function readJson(request) {
    const text = await request.text();
    if (text.length > 16 * 1024) throw new HttpError(413, 'That is too long.');
    if (!text) return {};
    try {
      const v = JSON.parse(text);
      return v && typeof v === 'object' ? v : {};
    } catch {
      throw new HttpError(400, 'That request could not be read.');
    }
  }

  function cleanText(s) {
    return String(s ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // ---------- moderation helpers ----------
  async function isBlocked(req) {
    return one('SELECT reason, expires_at FROM blocks WHERE hash IN (?, ?) AND expires_at > ? ORDER BY expires_at DESC LIMIT 1', req.visitor, req.net, now());
  }

  async function addStrike(req, severity) {
    const t = now();
    await run('INSERT INTO strikes (author_hash, net_hash, severity, created_at) VALUES (?, ?, ?, ?)', req.visitor, req.net, severity, t);
    const since = t - LIMITS.strikeWindowMs;
    const a = (await one('SELECT COALESCE(SUM(severity),0) AS s FROM strikes WHERE author_hash = ? AND created_at > ?', req.visitor, since)).s;
    const n = (await one('SELECT COALESCE(SUM(severity),0) AS s FROM strikes WHERE net_hash = ? AND created_at > ?', req.net, since)).s;
    if (a >= LIMITS.strikePointsToBlock || n >= LIMITS.strikePointsToBlock) {
      const until = t + LIMITS.autoBlockMs;
      const reason = 'Repeated submissions held by screening';
      await db.batch([
        db.prepare("INSERT INTO blocks (kind, hash, reason, created_at, expires_at) VALUES ('author', ?, ?, ?, ?)").bind(req.visitor, reason, t, until),
        db.prepare("INSERT INTO blocks (kind, hash, reason, created_at, expires_at) VALUES ('net', ?, ?, ?, ?)").bind(req.net, reason, t, until),
      ]);
    }
  }

  async function screen(req, text) {
    const recentBodies = (await all(
      'SELECT body FROM comments WHERE (author_hash = ? OR net_hash = ?) AND created_at > ? ORDER BY created_at DESC LIMIT 20',
      req.visitor, req.net, now() - 24 * 3600e3,
    )).map((r) => r.body);
    const flags = screenText(text, { recentBodies });
    const r = await screenAI(text);
    flags.push(...r.flags);
    if (r.used && !r.ok && aiRequired) flags.push({ category: 'spam', severity: 0, detail: 'AI screening unavailable, held for a person to check' });
    const maxSeverity = flags.reduce((m, f) => Math.max(m, f.severity), 0);
    return { flags, held: flags.length > 0, maxSeverity };
  }

  async function labelFor(apologyId, author) {
    const existing = await one('SELECT label FROM labels WHERE apology_id = ? AND author_hash = ?', apologyId, author);
    if (existing) return existing.label;
    const used = new Set((await all('SELECT label FROM labels WHERE apology_id = ?', apologyId)).map((r) => r.label));
    const free = LABELS.filter((l) => !used.has(l));
    let label;
    if (free.length) label = free[Math.floor(Math.random() * free.length)];
    else {
      // All names taken on a busy apology: add a number so two people never share one.
      const base = LABELS[Math.floor(Math.random() * LABELS.length)];
      let n = 2;
      while (used.has(`${base} (${n})`)) n++;
      label = `${base} (${n})`;
    }
    await run('INSERT OR IGNORE INTO labels (apology_id, author_hash, label) VALUES (?, ?, ?)', apologyId, author, label);
    return (await one('SELECT label FROM labels WHERE apology_id = ? AND author_hash = ?', apologyId, author)).label;
  }

  function publicApology(a) {
    return { id: a.public_id, body: a.body, created_at: a.created_at, comments_enabled: !!a.comments_enabled, comment_count: a.comment_count ?? 0 };
  }

  const zeroReactions = () => Object.fromEntries(REACTIONS.map((e) => [e, 0]));
  const blockedMsg = 'Posting is paused from this browser for now because of earlier submissions. Please try again later.';

  // ---------- routes ----------
  const routes = [];
  const route = (method, pattern, handler, { admin = false } = {}) => routes.push({ method, pattern, handler, admin });

  route('GET', /^\/api\/config$/, () =>
    json({
      limits: { commentMax: LIMITS.commentMax, commentMin: LIMITS.commentMin, apologyMax: LIMITS.apologyMax, apologyMin: LIMITS.apologyMin, maxDepth: LIMITS.maxDepth },
      reactions: REACTIONS,
      reportReasons: REPORT_REASONS,
    }));

  route('GET', /^\/api\/apologies$/, async () => {
    const rows = await all(`
      SELECT a.*, (SELECT COUNT(*) FROM comments c WHERE c.apology_id = a.id AND c.status = 'approved') AS comment_count
      FROM apologies a WHERE a.status = 'published' ORDER BY a.created_at DESC LIMIT 200`);
    return json({ apologies: rows.map(publicApology) });
  });

  route('POST', /^\/api\/apologies$/, async (req) => {
    const body = cleanText(req.body.body);
    if (body.length < LIMITS.apologyMin) throw new HttpError(400, `Please write at least ${LIMITS.apologyMin} characters.`);
    if (body.length > LIMITS.apologyMax) throw new HttpError(400, `Please keep it under ${LIMITS.apologyMax} characters.`);
    if (await isBlocked(req)) throw new HttpError(403, blockedMsg);
    if ((await limited(`apology:${req.visitor}`, 3, 3600e3)) || (await limited(`apology-net:${req.net}`, 6, 3600e3))) {
      throw new HttpError(429, 'You have shared a few apologies already. Please take a breath and try again in a little while.');
    }
    const s = await screen(req, body);
    if (s.maxSeverity >= 2) await addStrike(req, s.maxSeverity);
    const pid = randomId();
    await run('INSERT INTO apologies (public_id, body, status, flags, created_at) VALUES (?, ?, ?, ?, ?)', pid, body, s.held ? 'pending' : 'published', JSON.stringify(s.flags), now());
    return json({ id: pid, status: s.held ? 'pending' : 'published' }, 201);
  });

  async function shapeComments(apology, req, sort) {
    const rows = await all(`
      SELECT c.*,
        (SELECT emoji FROM reactions r WHERE r.comment_id = c.id AND r.visitor_hash = ?) AS my_reaction
      FROM comments c
      WHERE c.apology_id = ? AND (c.status = 'approved' OR (c.status = 'pending' AND c.author_hash = ?))
      ORDER BY c.created_at ASC, c.id ASC`, req.visitor, apology.id, req.visitor);
    const counts = await all(`
      SELECT r.comment_id, r.emoji, COUNT(*) AS n FROM reactions r
      JOIN comments c ON c.id = r.comment_id
      WHERE c.apology_id = ? GROUP BY r.comment_id, r.emoji`, apology.id);
    const byComment = new Map();
    for (const c of counts) {
      if (!byComment.has(c.comment_id)) byComment.set(c.comment_id, {});
      byComment.get(c.comment_id)[c.emoji] = c.n;
    }
    const nodes = new Map();
    const roots = [];
    for (const r of rows) {
      nodes.set(r.id, {
        id: r.public_id,
        label: r.label,
        body: r.body,
        created_at: r.created_at,
        depth: r.depth,
        pending: r.status === 'pending',
        mine: r.author_hash === req.visitor,
        reactions: Object.fromEntries(REACTIONS.map((e) => [e, byComment.get(r.id)?.[e] || 0])),
        my_reaction: r.my_reaction || null,
        replies: [],
        _parent: r.parent_id,
      });
    }
    for (const n of nodes.values()) {
      const parent = n._parent && nodes.get(n._parent);
      delete n._parent;
      if (parent) parent.replies.push(n);
      else if (n.depth === 0) roots.push(n);
      // A reply whose parent is no longer visible is left out, so nothing shows out of context.
    }
    if (sort === 'newest') roots.reverse();
    const { n } = await one("SELECT COUNT(*) AS n FROM comments WHERE apology_id = ? AND status = 'approved'", apology.id);
    return { comments: roots, comment_count: n };
  }

  route('GET', /^\/api\/apologies\/([\w-]+)$/, async (req, [id]) => {
    const a = await one("SELECT * FROM apologies WHERE public_id = ? AND status = 'published'", id);
    if (!a) throw new HttpError(404, 'This apology could not be found.');
    const sort = req.url.searchParams.get('sort') === 'newest' ? 'newest' : 'oldest';
    const { comments, comment_count } = await shapeComments(a, req, sort);
    return json({ apology: { ...publicApology(a), comment_count }, comments, sort });
  });

  route('POST', /^\/api\/apologies\/([\w-]+)\/comments$/, async (req, [id]) => {
    const a = await one("SELECT * FROM apologies WHERE public_id = ? AND status = 'published'", id);
    if (!a) throw new HttpError(404, 'This apology could not be found.');
    if (!a.comments_enabled) throw new HttpError(403, 'Comments are closed on this apology.');
    if (req.body.acknowledged !== true) throw new HttpError(400, 'Please confirm you understand how anonymous posting works.');
    const body = cleanText(req.body.body);
    if (body.length < LIMITS.commentMin) throw new HttpError(400, 'Your comment is a little too short.');
    if (body.length > LIMITS.commentMax) throw new HttpError(400, `Please keep it under ${LIMITS.commentMax} characters.`);

    let parentId = null;
    let depth = 0;
    if (req.body.parent_id) {
      const p = await one("SELECT * FROM comments WHERE public_id = ? AND apology_id = ? AND status = 'approved'", String(req.body.parent_id), a.id);
      if (!p) throw new HttpError(404, 'The comment you are replying to is no longer available.');
      if (p.depth + 1 >= LIMITS.maxDepth) {
        // At the nesting limit, the reply joins the same conversation one level up.
        parentId = p.parent_id;
        depth = p.depth;
      } else {
        parentId = p.id;
        depth = p.depth + 1;
      }
    }

    if (await isBlocked(req)) throw new HttpError(403, blockedMsg);
    if ((await limited(`comment:${req.visitor}`, 6, 10 * 60e3)) || (await limited(`comment-net:${req.net}`, 15, 10 * 60e3))) {
      throw new HttpError(429, 'You are writing quickly. Please wait a few minutes before posting again.');
    }

    const s = await screen(req, body);
    if (s.maxSeverity >= 2) await addStrike(req, s.maxSeverity);
    const status = s.held ? 'pending' : 'approved';
    const pid = randomId();
    const label = await labelFor(a.id, req.visitor);
    const t = now();
    await run(`INSERT INTO comments (public_id, apology_id, parent_id, depth, body, label, status, flags, author_hash, net_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      pid, a.id, parentId, depth, body, label, status, JSON.stringify(s.flags), req.visitor, req.net, t);
    return json({
      status,
      comment: { id: pid, label, body, created_at: t, depth, pending: status === 'pending', mine: true, reactions: zeroReactions(), my_reaction: null, replies: [] },
      message: status === 'approved'
        ? `Your words are shared, as ${label}.`
        : 'Thank you. Your words are waiting for a gentle review before others can see them. Only you can see them for now.',
    }, 201);
  });

  route('PUT', /^\/api\/comments\/([\w-]+)\/reaction$/, async (req, [id]) => {
    const c = await one("SELECT id FROM comments WHERE public_id = ? AND status = 'approved'", id);
    if (!c) throw new HttpError(404, 'This comment is no longer available.');
    const emoji = req.body.emoji ?? null;
    if (emoji !== null && !REACTIONS.includes(emoji)) throw new HttpError(400, 'Unknown reaction.');
    if ((await limited(`react:${req.visitor}`, 60, 60e3)) || (await limited(`react-net:${req.net}`, 300, 60e3))) throw new HttpError(429, 'Slow down a little, please.');
    if (emoji === null) await run('DELETE FROM reactions WHERE comment_id = ? AND visitor_hash = ?', c.id, req.visitor);
    else {
      await run(`INSERT INTO reactions (comment_id, visitor_hash, emoji, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (comment_id, visitor_hash) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at`, c.id, req.visitor, emoji, now());
    }
    const rows = await all('SELECT emoji, COUNT(*) AS n FROM reactions WHERE comment_id = ? GROUP BY emoji', c.id);
    const reactions = Object.fromEntries(REACTIONS.map((e) => [e, rows.find((r) => r.emoji === e)?.n || 0]));
    return json({ reactions, my_reaction: emoji });
  });

  route('POST', /^\/api\/comments\/([\w-]+)\/report$/, async (req, [id]) => {
    const c = await one("SELECT * FROM comments WHERE public_id = ? AND status IN ('approved','hidden')", id);
    if (!c) throw new HttpError(404, 'This comment is no longer available.');
    const reason = String(req.body.reason || '');
    if (!REPORT_REASONS[reason]) throw new HttpError(400, 'Please choose a reason.');
    const note = cleanText(req.body.note).slice(0, 300) || null;
    if (await limited(`report:${req.visitor}`, 20, 3600e3)) throw new HttpError(429, 'You have sent many reports. Please try again later.');
    const r = await run('INSERT OR IGNORE INTO reports (comment_id, visitor_hash, reason, note, created_at) VALUES (?, ?, ?, ?, ?)', c.id, req.visitor, reason, note, now());
    if (r.meta.changes) {
      await run('UPDATE comments SET report_count = report_count + 1 WHERE id = ?', c.id);
      const { n } = await one('SELECT COUNT(*) AS n FROM reports WHERE comment_id = ? AND resolved = 0', c.id);
      const urgent = reason === 'threat' || reason === 'sexual';
      if (c.status === 'approved' && (n >= LIMITS.reportsToHide || (urgent && n >= 2))) {
        await run("UPDATE comments SET status = 'hidden', hidden_reason = 'Hidden automatically after reports' WHERE id = ?", c.id);
      }
    }
    return json({ ok: true, message: 'Thank you for looking out for others. A person will review this.' });
  });

  // ---------- admin ----------
  const ADMIN_TTL = 12 * 3600e3;

  route('POST', /^\/api\/admin\/login$/, async (req) => {
    if (!adminToken) throw new HttpError(503, 'Set ADMIN_TOKEN on the server to enable the admin area.');
    if (await limited(`admin-login:${req.net}`, 8, 15 * 60e3)) throw new HttpError(429, 'Too many attempts. Try again later.');
    if (!(await hash.equals(String(req.body.token || ''), adminToken))) throw new HttpError(401, 'That token is not right.');
    return json({ ok: true }, 200, { 'Set-Cookie': cookie('sa', await hash.sign(String(now() + ADMIN_TTL)), ADMIN_TTL / 1000) });
  });
  route('POST', /^\/api\/admin\/logout$/, async () => json({ ok: true }, 200, { 'Set-Cookie': cookie('sa', '', 0) }));

  route('GET', /^\/api\/admin\/me$/, async () => json({ ok: true, ai: !!ai }), { admin: true });

  async function adminComment(c) {
    const reports = await all('SELECT reason, note, created_at FROM reports WHERE comment_id = ? AND resolved = 0 ORDER BY created_at', c.id);
    const since = now() - LIMITS.strikeWindowMs;
    const { s } = await one('SELECT COALESCE(SUM(severity),0) AS s FROM strikes WHERE author_hash = ? AND created_at > ?', c.author_hash, since);
    const blocked = !!(await one('SELECT 1 AS b FROM blocks WHERE hash = ? AND expires_at > ?', c.author_hash, now()));
    return {
      id: c.public_id,
      apology: { id: c.apology_public_id, excerpt: c.apology_body.slice(0, 140) },
      label: c.label,
      body: c.body,
      status: c.status,
      hidden_reason: c.hidden_reason,
      depth: c.depth,
      flags: JSON.parse(c.flags).map((f) => ({ ...f, name: CATEGORIES[f.category] || f.category })),
      reports: reports.map((r) => ({ ...r, reason_name: REPORT_REASONS[r.reason] })),
      author_recent_strikes: s,
      author_blocked: blocked,
      created_at: c.created_at,
    };
  }

  route('GET', /^\/api\/admin\/queue$/, async (req) => {
    const f = req.url.searchParams.get('filter');
    const filter = ['pending', 'reported', 'hidden', 'approved', 'removed'].includes(f) ? f : 'pending';
    const where = {
      pending: "c.status = 'pending'",
      reported: 'EXISTS (SELECT 1 FROM reports r WHERE r.comment_id = c.id AND r.resolved = 0)',
      hidden: "c.status = 'hidden'",
      approved: "c.status = 'approved'",
      removed: "c.status = 'removed'",
    }[filter];
    const rows = await all(`SELECT c.*, a.public_id AS apology_public_id, a.body AS apology_body FROM comments c JOIN apologies a ON a.id = c.apology_id WHERE ${where} ORDER BY c.created_at DESC LIMIT 200`);
    const totals = await one(`SELECT
      (SELECT COUNT(*) FROM comments WHERE status = 'pending') AS pending,
      (SELECT COUNT(DISTINCT comment_id) FROM reports WHERE resolved = 0) AS reported,
      (SELECT COUNT(*) FROM comments WHERE status = 'hidden') AS hidden,
      (SELECT COUNT(*) FROM apologies WHERE status = 'pending') AS apologies_pending`);
    const comments = [];
    for (const r of rows) comments.push(await adminComment(r));
    return json({ filter, totals, comments });
  }, { admin: true });

  route('POST', /^\/api\/admin\/comments\/([\w-]+)\/([a-z-]+)$/, async (req, [id, action]) => {
    const c = await one('SELECT * FROM comments WHERE public_id = ?', id);
    if (!c) throw new HttpError(404, 'Comment not found.');
    const t = now();
    const p = (sql, ...a) => db.prepare(sql).bind(...a);
    switch (action) {
      case 'approve':
        await db.batch([
          p("UPDATE comments SET status = 'approved', hidden_reason = NULL, reviewed_at = ? WHERE id = ?", t, c.id),
          p('UPDATE reports SET resolved = 1 WHERE comment_id = ?', c.id),
        ]);
        break;
      case 'hide':
        await run("UPDATE comments SET status = 'hidden', hidden_reason = 'Hidden by a moderator', reviewed_at = ? WHERE id = ?", t, c.id);
        break;
      case 'remove':
        // Removal wipes the text. Replies under it disappear from public view with it.
        await db.batch([
          p("UPDATE comments SET status = 'removed', body = '[removed]', hidden_reason = 'Removed by a moderator', reviewed_at = ? WHERE id = ?", t, c.id),
          p('UPDATE reports SET resolved = 1 WHERE comment_id = ?', c.id),
          p('DELETE FROM reactions WHERE comment_id = ?', c.id),
        ]);
        break;
      case 'dismiss-reports':
        await run('UPDATE reports SET resolved = 1 WHERE comment_id = ?', c.id);
        break;
      case 'block-author': {
        const days = Math.min(Math.max(Number(req.body.days) || 7, 1), 90);
        const until = t + days * 24 * 3600e3;
        await db.batch([
          p("INSERT INTO blocks (kind, hash, reason, created_at, expires_at) VALUES ('author', ?, 'Blocked by a moderator', ?, ?)", c.author_hash, t, until),
          // The network hash changes daily anyway, so a network block lasts at most a day.
          p("INSERT INTO blocks (kind, hash, reason, created_at, expires_at) VALUES ('net', ?, 'Blocked by a moderator', ?, ?)", c.net_hash, t, Math.min(until, t + 24 * 3600e3)),
          p("UPDATE comments SET status = 'hidden', hidden_reason = 'Author blocked' WHERE author_hash = ? AND status = 'pending'", c.author_hash),
        ]);
        break;
      }
      default:
        throw new HttpError(400, 'Unknown action.');
    }
    return json({ ok: true });
  }, { admin: true });

  route('GET', /^\/api\/admin\/apologies$/, async () => {
    const rows = await all(`SELECT a.*,
      (SELECT COUNT(*) FROM comments c WHERE c.apology_id = a.id AND c.status = 'approved') AS comment_count,
      (SELECT COUNT(*) FROM comments c WHERE c.apology_id = a.id AND c.status = 'pending') AS pending_count
      FROM apologies a ORDER BY (a.status = 'pending') DESC, a.created_at DESC LIMIT 500`);
    return json({
      apologies: rows.map((a) => ({
        ...publicApology(a), status: a.status, pending_count: a.pending_count,
        flags: JSON.parse(a.flags).map((f) => ({ ...f, name: CATEGORIES[f.category] || f.category })),
      })),
    });
  }, { admin: true });

  route('POST', /^\/api\/admin\/apologies\/([\w-]+)$/, async (req, [id]) => {
    const a = await one('SELECT id FROM apologies WHERE public_id = ?', id);
    if (!a) throw new HttpError(404, 'Apology not found.');
    if (typeof req.body.comments_enabled === 'boolean') await run('UPDATE apologies SET comments_enabled = ? WHERE id = ?', req.body.comments_enabled ? 1 : 0, a.id);
    if (['published', 'hidden'].includes(req.body.status)) await run('UPDATE apologies SET status = ? WHERE id = ?', req.body.status, a.id);
    return json({ ok: true });
  }, { admin: true });

  route('GET', /^\/api\/admin\/blocks$/, async () =>
    json({ blocks: await all('SELECT id, kind, reason, created_at, expires_at FROM blocks WHERE expires_at > ? ORDER BY created_at DESC', now()) }), { admin: true });
  route('DELETE', /^\/api\/admin\/blocks\/(\d+)$/, async (req, [id]) => {
    await run('DELETE FROM blocks WHERE id = ?', Number(id));
    return json({ ok: true });
  }, { admin: true });

  // ---------- dispatcher ----------
  return async function handle(request, { ip } = {}) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return null;
    try {
      const method = request.method.toUpperCase();
      // Every state-changing call must carry our header: this blocks cross-site form posts.
      if (method !== 'GET' && request.headers.get('X-Sympathy') !== '1') throw new HttpError(403, 'Missing request header.');
      let match = null;
      let found = null;
      for (const r of routes) {
        const m = url.pathname.match(r.pattern);
        if (m && r.method === method) {
          found = r;
          match = m.slice(1);
          break;
        }
      }
      if (!found) throw new HttpError(404, 'Not found.');

      await ensureSchema();
      const cookies = parseCookies(request.headers.get('Cookie'));
      const setCookies = [];
      let token = cookies.sv;
      if (!token || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) {
        token = randomId(24);
        setCookies.push(cookie('sv', token, 365 * 24 * 3600));
      }
      if (found.admin) {
        const v = await hash.verify(cookies.sa);
        if (!adminToken || !v || Number(v) < now()) throw new HttpError(401, 'Please sign in as an administrator.');
      }
      const req = {
        url,
        visitor: await hash.visitor(token),
        net: await hash.net(ip),
        body: method === 'GET' || method === 'DELETE' ? {} : await readJson(request),
      };
      const res = await found.handler(req, match);
      for (const c of setCookies) res.headers.append('Set-Cookie', c);
      maybePrune().catch(() => {});
      return res;
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Something went wrong on our side. Please try again.' }, 500);
    }
  };
}
