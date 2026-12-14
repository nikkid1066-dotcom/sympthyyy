process.removeAllListeners('warning');
import test from 'node:test';
import assert from 'node:assert';
import { openLocalD1 } from '../src/node-d1.js';
import { createNodeServer } from '../server.js';

const start = (opts) => new Promise((resolve) => {
  const server = createNodeServer({ env: {}, ...opts });
  server.listen(0, () => resolve(server));
});

function client(base) {
  let cookie = '';
  return async function call(method, path, body, { header = true } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(header ? { 'X-Sympathy': '1' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie();
    if (set.length) {
      const jar = Object.fromEntries(cookie.split('; ').filter(Boolean).map((c) => c.split('=')));
      for (const s of set) {
        const [kv] = s.split(';');
        const [k, v] = kv.split('=');
        jar[k] = v;
      }
      cookie = Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');
    }
    return { status: res.status, data: await res.json().catch(() => ({})), headers: res.headers };
  };
}

test('anonymous comment system end to end', async (t) => {
  const server = await start({ db: openLocalD1(':memory:'), secret: 'test-secret-0123456789', adminToken: 'admin-token-xyz', screenAI: async () => ({ flags: [], ok: true, used: false }) });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const alice = client(base);
  const bob = client(base);
  const carol = client(base);
  const dave = client(base);
  const admin = client(base);

  // An apology
  let r = await alice('POST', '/api/apologies', { body: "I am sorry I wasn't there when you needed me. I still regret it." });
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.data.status, 'published');
  const aid = r.data.id;

  // Requests without the header are refused (cross-site form protection)
  r = await alice('POST', `/api/apologies/${aid}/comments`, { body: 'hi there', acknowledged: true }, { header: false });
  assert.strictEqual(r.status, 403);

  // Must acknowledge how anonymity works
  r = await bob('POST', `/api/apologies/${aid}/comments`, { body: 'Sometimes life teaches us things too late. I hope you find peace.' });
  assert.strictEqual(r.status, 400);

  r = await bob('POST', `/api/apologies/${aid}/comments`, { body: 'Sometimes life teaches us things too late. I hope you find peace.', acknowledged: true });
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.data.status, 'approved');
  const c1 = r.data.comment;
  assert.match(c1.label, /\w/);

  // Reply from another visitor gets a different label; the same visitor keeps theirs
  r = await carol('POST', `/api/apologies/${aid}/comments`, { body: 'I went through something similar. Forgive yourself.', parent_id: c1.id, acknowledged: true });
  assert.strictEqual(r.status, 201);
  const reply = r.data.comment;
  assert.notStrictEqual(reply.label, c1.label);
  assert.strictEqual(reply.depth, 1);
  r = await bob('POST', `/api/apologies/${aid}/comments`, { body: 'Thank you, that means a lot.', parent_id: reply.id, acknowledged: true });
  assert.strictEqual(r.data.comment.label, c1.label);
  assert.strictEqual(r.data.comment.depth, 2);
  // Nesting limit: replying at the deepest level stays at that level
  const deep = r.data.comment;
  r = await carol('POST', `/api/apologies/${aid}/comments`, { body: 'Of course. Take care.', parent_id: deep.id, acknowledged: true });
  assert.strictEqual(r.data.comment.depth, 2);

  // Flagged comment is held, visible only to its author
  r = await dave('POST', `/api/apologies/${aid}/comments`, { body: 'call me on 555 201 3344', acknowledged: true });
  assert.strictEqual(r.data.status, 'pending');
  const held = r.data.comment;
  let view = await dave('GET', `/api/apologies/${aid}`);
  assert.ok(view.data.comments.some((c) => c.id === held.id && c.pending));
  view = await alice('GET', `/api/apologies/${aid}`);
  assert.ok(!view.data.comments.some((c) => c.id === held.id));
  assert.strictEqual(view.data.apology.comment_count, 4);

  // No internal identifiers leak to the public
  const json = JSON.stringify(view.data);
  assert.ok(!/author_hash|net_hash|visitor_hash|"apology_id"|"parent_id"/.test(json));
  assert.ok(!/127\.0\.0\.1/.test(json));

  // Sorting
  r = await bob('POST', `/api/apologies/${aid}/comments`, { body: 'Another gentle thought for you.', acknowledged: true });
  const newest = await alice('GET', `/api/apologies/${aid}?sort=newest`);
  const oldest = await alice('GET', `/api/apologies/${aid}?sort=oldest`);
  assert.strictEqual(newest.data.comments[0].id, r.data.comment.id);
  assert.strictEqual(oldest.data.comments[0].id, c1.id);

  // Reactions: one per visitor, changeable, removable
  r = await alice('PUT', `/api/comments/${c1.id}/reaction`, { emoji: '❤️' });
  assert.strictEqual(r.data.reactions['❤️'], 1);
  r = await alice('PUT', `/api/comments/${c1.id}/reaction`, { emoji: '🫂' });
  assert.strictEqual(r.data.reactions['❤️'], 0);
  assert.strictEqual(r.data.reactions['🫂'], 1);
  r = await carol('PUT', `/api/comments/${c1.id}/reaction`, { emoji: '🫂' });
  assert.strictEqual(r.data.reactions['🫂'], 2);
  r = await alice('PUT', `/api/comments/${c1.id}/reaction`, { emoji: null });
  assert.strictEqual(r.data.reactions['🫂'], 1);
  r = await alice('PUT', `/api/comments/${c1.id}/reaction`, { emoji: '👍' });
  assert.strictEqual(r.status, 400);
  view = await carol('GET', `/api/apologies/${aid}`);
  assert.strictEqual(view.data.comments.find((c) => c.id === c1.id).my_reaction, '🫂');

  // Reports: duplicates ignored, three unique reports hide it
  for (const who of [alice, carol, carol, dave]) {
    r = await who('POST', `/api/comments/${reply.id}/report`, { reason: 'unkind' });
    assert.strictEqual(r.status, 200);
  }
  view = await alice('GET', `/api/apologies/${aid}`);
  const root = view.data.comments.find((c) => c.id === c1.id);
  assert.strictEqual(root.replies.length, 0, 'reported reply hidden along with its replies');

  // Admin
  r = await admin('GET', '/api/admin/queue');
  assert.strictEqual(r.status, 401);
  r = await admin('POST', '/api/admin/login', { token: 'wrong' });
  assert.strictEqual(r.status, 401);
  r = await admin('POST', '/api/admin/login', { token: 'admin-token-xyz' });
  assert.strictEqual(r.status, 200);
  r = await admin('GET', '/api/admin/queue?filter=pending');
  assert.ok(r.data.comments.some((c) => c.id === held.id && c.flags.length));
  assert.ok(!/author_hash|net_hash/.test(JSON.stringify(r.data)));
  r = await admin('GET', '/api/admin/queue?filter=reported');
  assert.ok(r.data.comments.some((c) => c.id === reply.id && c.reports.length === 3));
  await admin('POST', `/api/admin/comments/${reply.id}/approve`, {});
  view = await alice('GET', `/api/apologies/${aid}`);
  assert.strictEqual(view.data.comments.find((c) => c.id === c1.id).replies.length, 1);
  await admin('POST', `/api/admin/comments/${held.id}/remove`, {});
  r = await admin('GET', '/api/admin/queue?filter=removed');
  assert.strictEqual(r.data.comments[0].body, '[removed]');

  // Disable comments on one apology
  await admin('POST', `/api/admin/apologies/${aid}`, { comments_enabled: false });
  r = await bob('POST', `/api/apologies/${aid}/comments`, { body: 'Still here for you.', acknowledged: true });
  assert.strictEqual(r.status, 403);
  view = await bob('GET', `/api/apologies/${aid}`);
  assert.strictEqual(view.data.apology.comments_enabled, false);
  await admin('POST', `/api/admin/apologies/${aid}`, { comments_enabled: true });

  // Block a sender
  r = await dave('POST', `/api/apologies/${aid}/comments`, { body: 'You are pathetic', acknowledged: true });
  assert.strictEqual(r.data.status, 'pending');
  await admin('POST', `/api/admin/comments/${r.data.comment.id}/block-author`, {});
  r = await dave('POST', `/api/apologies/${aid}/comments`, { body: 'hello friend', acknowledged: true });
  assert.strictEqual(r.status, 403);
  r = await admin('GET', '/api/admin/blocks');
  assert.ok(r.data.blocks.length >= 1);
  assert.ok(!JSON.stringify(r.data).includes('hash'));
});

test('repeated abusive submissions block automatically', async (t) => {
  const server = await start({ db: openLocalD1(':memory:'), secret: 'test-secret-0123456789', adminToken: '', screenAI: async () => ({ flags: [], ok: true, used: false }) });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const troll = client(base);
  const a = await troll('POST', '/api/apologies', { body: 'I am sorry for everything I said.' });
  const statuses = [];
  for (const msg of ["I'll find you and hurt you", 'go die', 'kys loser']) {
    const r = await troll('POST', `/api/apologies/${a.data.id}/comments`, { body: msg, acknowledged: true });
    statuses.push(r.status);
  }
  assert.deepStrictEqual(statuses.slice(0, 2), [201, 201]);
  assert.strictEqual(statuses[2], 403);
  // A fresh browser on the same network is also paused for the day
  const fresh = client(base);
  const r = await fresh('POST', `/api/apologies/${a.data.id}/comments`, { body: 'hello', acknowledged: true });
  assert.strictEqual(r.status, 403);
});

test('AI flags hold a comment the rules would allow; AI outage can hold everything', async (t) => {
  const server = await start({ db: openLocalD1(':memory:'),
    secret: 'test-secret-0123456789', aiRequired: true,
    screenAI: async (text) => (text.includes('down') ? { flags: [], ok: false, used: true } : { flags: text.includes('subtle') ? [{ category: 'harassment', severity: 2, detail: 'AI: veiled insult' }] : [], ok: true, used: true }),
  });
  t.after(() => server.close());
  const c = client(`http://127.0.0.1:${server.address().port}`);
  const a = await c('POST', '/api/apologies', { body: 'I am sorry for everything I said.' });
  let r = await c('POST', `/api/apologies/${a.data.id}/comments`, { body: 'what a subtle way to fish for pity', acknowledged: true });
  assert.strictEqual(r.data.status, 'pending');
  r = await c('POST', `/api/apologies/${a.data.id}/comments`, { body: 'model is down but this is kind', acknowledged: true });
  assert.strictEqual(r.data.status, 'pending');
  r = await c('POST', `/api/apologies/${a.data.id}/comments`, { body: 'peace to you', acknowledged: true });
  assert.strictEqual(r.data.status, 'approved');
});
