'use strict';
const { api, el, toast, timeEl, plural } = window.S;

let tab = 'pending';
const list = document.getElementById('admin-list');

async function start() {
  try {
    const me = await api('/api/admin/me');
    showPanel(me);
  } catch {
    document.getElementById('login').hidden = false;
  }
}

function showPanel(me) {
  document.getElementById('login').hidden = true;
  document.getElementById('panel').hidden = false;
  document.getElementById('ai-status').textContent = me.ai
    ? 'Screening: rules plus the AI moderation model.'
    : 'Screening: rules only. Connect an Unsloth model to add AI screening.';
  load();
}

document.getElementById('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('login-error');
  err.textContent = '';
  try {
    await api('/api/admin/login', { method: 'POST', body: { token: document.getElementById('token').value } });
    document.getElementById('token').value = '';
    showPanel(await api('/api/admin/me'));
  } catch (x) {
    err.textContent = x.message;
  }
});
document.getElementById('logout').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST', body: {} }).catch(() => {});
  location.reload();
});
document.querySelectorAll('[data-tab]').forEach((b) =>
  b.addEventListener('click', () => {
    tab = b.dataset.tab;
    document.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    load();
  }),
);

function flagsRow(flags) {
  if (!flags.length) return null;
  return el('div', { class: 'flags' }, flags.map((f) => el('span', { class: `flag sev${f.severity}`, title: f.detail, text: `${f.name}: ${f.detail}` })));
}

async function act(id, action, confirmText, body = {}) {
  if (confirmText && !window.confirm(confirmText)) return;
  try {
    await api(`/api/admin/comments/${encodeURIComponent(id)}/${action}`, { method: 'POST', body });
    toast('Done.');
    load();
  } catch (e) {
    toast(e.message, 'error');
  }
}

function commentCard(c) {
  const b = (text, action, cls = 'btn-outline', confirmText) =>
    el('button', { type: 'button', class: `btn ${cls}`, text, onclick: () => act(c.id, action, confirmText) });
  const actions = [];
  if (c.status !== 'approved') actions.push(b(c.status === 'pending' ? 'Approve and publish' : 'Restore', 'approve', 'btn-primary'));
  if (c.status === 'approved' && c.reports.length) actions.push(b('Keep it, dismiss reports', 'dismiss-reports'));
  if (c.status === 'approved' || c.status === 'pending') actions.push(b('Hide', 'hide'));
  if (c.status !== 'removed') actions.push(b('Remove', 'remove', 'btn-danger', 'Remove this comment for good? Its text will be deleted, and replies under it will no longer be shown.'));
  if (!c.author_blocked) actions.push(b('Block this sender (7 days)', 'block-author', 'btn-outline', 'Block whoever sent this from posting for 7 days? Their other waiting comments will be hidden.'));

  return el('article', { class: 'card admin-item' },
    el('div', { class: 'kv' },
      el('strong', { text: c.label }), ' · ', timeEl(c.created_at), ' · ', c.depth ? `reply (level ${c.depth + 1})` : 'comment',
      ' · status: ', el('strong', { text: c.status }), c.hidden_reason ? ` (${c.hidden_reason})` : '',
    ),
    el('p', { class: 'comment-body', text: c.body }),
    flagsRow(c.flags),
    c.reports.length
      ? el('div', { class: 'kv' }, el('strong', { text: plural(c.reports.length, 'open report', 'open reports') }), ': ',
          c.reports.map((r) => `${r.reason_name}${r.note ? ` (“${r.note}”)` : ''}`).join('; '))
      : null,
    c.author_recent_strikes || c.author_blocked
      ? el('div', { class: 'kv' }, `Sender: ${c.author_recent_strikes} screening strike points in the last 24 hours${c.author_blocked ? ', currently blocked' : ''}.`)
      : null,
    el('div', { class: 'kv' }, 'On: ', el('a', { href: `/a/${encodeURIComponent(c.apology.id)}`, target: '_blank', rel: 'noopener', text: `“${c.apology.excerpt}…”` })),
    el('div', { class: 'admin-actions' }, actions),
  );
}

function apologyCard(a) {
  const toggle = el('input', { type: 'checkbox' });
  toggle.checked = a.comments_enabled;
  toggle.addEventListener('change', async () => {
    try {
      await api(`/api/admin/apologies/${encodeURIComponent(a.id)}`, { method: 'POST', body: { comments_enabled: toggle.checked } });
      toast(toggle.checked ? 'Comments turned on.' : 'Comments turned off for this apology.');
    } catch (e) {
      toggle.checked = !toggle.checked;
      toast(e.message, 'error');
    }
  });
  const setStatus = async (status) => {
    try {
      await api(`/api/admin/apologies/${encodeURIComponent(a.id)}`, { method: 'POST', body: { status } });
      load();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  return el('article', { class: 'card admin-item' },
    el('div', { class: 'kv' }, 'status: ', el('strong', { text: a.status }), ' · ', timeEl(a.created_at), ' · ',
      plural(a.comment_count, 'published comment', 'published comments'), a.pending_count ? ` · ${a.pending_count} waiting` : ''),
    el('p', { class: 'apology-quote', text: a.body }),
    flagsRow(a.flags),
    el('div', { class: 'admin-actions' },
      el('label', { class: 'switch' }, toggle, 'Comments allowed'),
      a.status !== 'published' ? el('button', { type: 'button', class: 'btn btn-primary', text: 'Publish', onclick: () => setStatus('published') }) : null,
      a.status !== 'hidden' ? el('button', { type: 'button', class: 'btn btn-outline', text: 'Hide apology', onclick: () => setStatus('hidden') }) : null,
      a.status === 'published' ? el('a', { class: 'btn btn-quiet', href: `/a/${encodeURIComponent(a.id)}`, target: '_blank', rel: 'noopener', text: 'View' }) : null,
    ),
  );
}

async function load() {
  list.replaceChildren(el('p', { class: 'muted', text: 'Loading…' }));
  try {
    const counts = await api('/api/admin/queue?filter=pending');
    for (const [k, v] of Object.entries(counts.totals)) {
      const badge = document.querySelector(`[data-count="${k}"]`);
      if (badge) {
        badge.textContent = v || '';
        badge.hidden = !v;
      }
    }
    if (tab === 'apologies') {
      const { apologies } = await api('/api/admin/apologies');
      list.replaceChildren(...(apologies.length ? apologies.map(apologyCard) : [el('p', { class: 'empty', text: 'No apologies yet.' })]));
    } else if (tab === 'blocks') {
      const { blocks } = await api('/api/admin/blocks');
      list.replaceChildren(
        el('p', { class: 'faint', text: 'Blocks hold only scrambled identifiers (never IP addresses) and expire on their own. Network blocks last at most a day.' }),
        ...(blocks.length
          ? blocks.map((b) => el('div', { class: 'card admin-item' },
              el('div', { class: 'kv' }, `${b.kind === 'net' ? 'Network' : 'Browser'} block · ${b.reason} · until `, new Date(b.expires_at).toLocaleString()),
              el('div', { class: 'admin-actions' }, el('button', { type: 'button', class: 'btn btn-outline', text: 'Lift block', onclick: async () => {
                await api(`/api/admin/blocks/${b.id}`, { method: 'DELETE' });
                load();
              } })),
            ))
          : [el('p', { class: 'empty', text: 'No active blocks.' })]),
      );
    } else {
      const data = tab === 'pending' ? counts : await api(`/api/admin/queue?filter=${tab}`);
      list.replaceChildren(...(data.comments.length ? data.comments.map(commentCard) : [el('p', { class: 'empty', text: 'Nothing here. All caught up.' })]));
    }
  } catch (e) {
    if (e.status === 401) location.reload();
    list.replaceChildren(el('div', { class: 'form-error', role: 'alert', text: e.message }));
  }
}

start();
