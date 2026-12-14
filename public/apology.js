'use strict';
const { api, el, toast, timeEl, plural } = window.S;

const apologyId = decodeURIComponent(location.pathname.split('/')[2] || '');
const ACK_KEY = 'sympathy:anon-ack';
const ackBoxes = new Set(); // keep every composer's confirmation in step
const state = { sort: 'oldest', config: null, apology: null, comments: [], reportTarget: null };

// ---------- composer (used for top-level comments and replies) ----------
function composer({ parentId = null, replyTo = null, onDone, onCancel } = {}) {
  const { commentMax, commentMin } = state.config.limits;
  const uid = Math.random().toString(36).slice(2, 8);
  const ta = el('textarea', {
    id: `c-${uid}`,
    maxlength: commentMax + 200, // let people paste and trim; the counter shows when it is too long
    placeholder: replyTo ? `Reply to ${replyTo} with a few kind words…` : 'Leave a few kind words for this stranger…',
    'aria-describedby': `count-${uid} note-${uid}`,
    rows: replyTo ? 3 : 4,
  });
  const counter = el('span', { class: 'counter', id: `count-${uid}`, 'aria-live': 'polite' });
  const ack = el('input', { type: 'checkbox', id: `ack-${uid}` });
  ack.checked = localStorage.getItem(ACK_KEY) === '1';
  const note = el('label', { class: 'anon-note', for: `ack-${uid}`, id: `note-${uid}` },
    ack,
    el('span', {},
      'I understand I’ll appear only as a gentle name like “A Stranger”. No account or profile is shown, though like any website, technical security logs may exist. ',
      el('a', { href: '/privacy', target: '_blank', rel: 'noopener', text: 'How anonymity works' }),
    ),
  );
  const error = el('div', { class: 'form-error', role: 'alert' });
  const submit = el('button', { class: 'btn btn-primary', type: 'submit', text: replyTo ? 'Post Reply' : 'Post Comment' });
  const cancel = onCancel ? el('button', { class: 'btn btn-quiet', type: 'button', text: 'Cancel', onclick: onCancel }) : null;

  let busy = false;
  const update = () => {
    const len = ta.value.length;
    const trimmed = ta.value.trim().length;
    counter.textContent = `${len} / ${commentMax}`;
    counter.className = `counter${len > commentMax ? ' over' : len > commentMax * 0.9 ? ' near' : ''}`;
    submit.disabled = busy || trimmed < commentMin || len > commentMax || !ack.checked;
  };
  ta.addEventListener('input', update);
  ack.addEventListener('change', () => {
    localStorage.setItem(ACK_KEY, ack.checked ? '1' : '0');
    for (const other of ackBoxes) {
      if (!other.input.isConnected) ackBoxes.delete(other);
      else if (other.input !== ack) {
        other.input.checked = ack.checked;
        other.update();
      }
    }
    update();
  });
  ackBoxes.add({ input: ack, update });

  const form = el('form', { class: 'composer', novalidate: true },
    el('label', { class: 'sr-only', for: `c-${uid}`, text: replyTo ? `Reply to ${replyTo}` : 'Your comment' }),
    ta,
    note,
    error,
    el('div', { class: 'row' }, counter, el('span', { class: 'spacer' }), cancel, submit),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    error.textContent = '';
    busy = true;
    update();
    ta.readOnly = true;
    submit.replaceChildren(el('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Posting…');
    try {
      const r = await api(`/api/apologies/${encodeURIComponent(apologyId)}/comments`, {
        method: 'POST',
        body: { body: ta.value, parent_id: parentId, acknowledged: true },
      });
      ta.value = '';
      toast(r.message);
      onDone && onDone(r);
    } catch (err) {
      error.textContent = err.message;
      if (err.status === 403 && /closed/i.test(err.message)) load();
    } finally {
      busy = false;
      ta.readOnly = false;
      submit.textContent = replyTo ? 'Post Reply' : 'Post Comment';
      update();
    }
  });
  update();
  form.focusInput = () => ta.focus();
  return form;
}

// ---------- comments ----------
function reactionBar(c) {
  const wrap = el('div', { class: 'reactions', role: 'group', 'aria-label': 'Reactions' });
  const names = { '❤️': 'love', '🫂': 'hug', '🥺': 'moved', '🕊️': 'peace', '🫶': 'support' };
  const render = () => {
    wrap.replaceChildren(
      ...state.config.reactions.map((emoji) => {
        const n = c.reactions[emoji] || 0;
        const mine = c.my_reaction === emoji;
        return el('button', {
          type: 'button', class: 'react', 'aria-pressed': String(mine),
          'aria-label': `${names[emoji] || emoji}${n ? `, ${n}` : ''}${mine ? ', your reaction' : ''}`,
          title: mine ? 'Remove your reaction' : `React with ${names[emoji] || emoji}`,
          onclick: () => react(emoji),
        }, el('span', { 'aria-hidden': 'true', text: emoji }), n ? el('span', { class: 'n', 'aria-hidden': 'true', text: n }) : null);
      }),
    );
  };
  async function react(emoji) {
    const before = { reactions: { ...c.reactions }, my_reaction: c.my_reaction };
    const next = c.my_reaction === emoji ? null : emoji;
    // Optimistic update so tapping feels instant on mobile.
    if (c.my_reaction) c.reactions[c.my_reaction] = Math.max(0, (c.reactions[c.my_reaction] || 1) - 1);
    if (next) c.reactions[next] = (c.reactions[next] || 0) + 1;
    c.my_reaction = next;
    render();
    try {
      const r = await api(`/api/comments/${encodeURIComponent(c.id)}/reaction`, { method: 'PUT', body: { emoji: next } });
      c.reactions = r.reactions;
      c.my_reaction = r.my_reaction;
    } catch (err) {
      Object.assign(c, before);
      toast(err.message, 'error');
    }
    render();
  }
  render();
  return wrap;
}

function commentNode(c) {
  const enabled = state.apology.comments_enabled;
  const li = el('li', { id: `c-${c.id}` });
  const replySlot = el('div', { class: 'reply-box', hidden: true });
  const actions = el('div', { class: 'comment-actions' });

  if (!c.pending) {
    actions.append(reactionBar(c), el('span', { class: 'spacer' }));
    if (enabled) {
      actions.append(el('button', {
        type: 'button', class: 'btn btn-quiet', text: 'Reply', 'aria-expanded': 'false',
        onclick: (e) => toggleReply(e.currentTarget),
      }));
    }
    if (!c.mine) actions.append(el('button', { type: 'button', class: 'btn btn-quiet', text: 'Report', onclick: () => openReport(c) }));
  }

  function toggleReply(btn) {
    if (!replySlot.hidden) {
      replySlot.hidden = true;
      replySlot.replaceChildren();
      btn.setAttribute('aria-expanded', 'false');
      return;
    }
    const form = composer({
      parentId: c.id,
      replyTo: c.label,
      onCancel: () => toggleReply(btn),
      onDone: () => load({ keepScroll: true }),
    });
    replySlot.replaceChildren(form);
    replySlot.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    form.focusInput();
  }

  li.append(
    el('article', { class: `comment${c.pending ? ' pending' : ''}`, 'aria-label': `Comment by ${c.label}` },
      el('div', { class: 'comment-head' },
        el('span', { class: 'comment-label', text: c.label }),
        c.mine ? el('span', { class: 'you-tag', text: 'you' }) : null,
        el('span', { 'aria-hidden': 'true', text: '·' }),
        timeEl(c.created_at),
      ),
      el('p', { class: 'comment-body', text: c.body }),
      c.pending ? el('span', { class: 'pending-note', text: 'Waiting for a gentle review. Only you can see this for now.' }) : null,
      actions,
      replySlot,
    ),
  );
  if (c.replies.length) li.append(el('ul', { class: 'thread' }, c.replies.map(commentNode)));
  return li;
}

function renderComments() {
  const list = document.getElementById('comments');
  const status = document.getElementById('comments-status');
  list.replaceChildren(...state.comments.map(commentNode));
  if (!state.comments.length) {
    status.replaceChildren(el('p', { class: 'empty', text: state.apology.comments_enabled
      ? 'No one has left words here yet. You could be the first stranger to offer some comfort.'
      : 'No comments were left here.' }));
  } else status.replaceChildren();
  const n = state.apology.comment_count;
  document.getElementById('comment-count').textContent = n ? `(${n})` : '';
}

function renderApology() {
  const a = state.apology;
  const art = document.getElementById('apology');
  art.removeAttribute('aria-busy');
  art.replaceChildren(
    el('p', { class: 'apology-quote', text: a.body }),
    el('div', { class: 'apology-meta' },
      el('span', {}, 'Shared anonymously ', timeEl(a.created_at)),
      el('span', { text: a.comment_count ? plural(a.comment_count, 'kind word', 'kind words') : 'No comments yet' }),
    ),
  );
  document.title = `“${a.body.slice(0, 60)}${a.body.length > 60 ? '…' : ''}” · Sympathy`;

  const slot = document.getElementById('composer-slot');
  if (!a.comments_enabled) {
    slot.replaceChildren(el('p', { class: 'closed', text: 'Comments are closed on this apology. You can still read what others have shared.' }));
  } else if (!slot.firstChild || slot.firstChild.classList.contains('closed')) {
    slot.replaceChildren(composer({ onDone: () => load({ keepScroll: true }) }));
  }
}

async function load({ keepScroll = false } = {}) {
  const y = window.scrollY;
  const status = document.getElementById('comments-status');
  if (!state.apology) status.replaceChildren(el('p', { class: 'empty', text: 'Loading comments…' }));
  try {
    const data = await api(`/api/apologies/${encodeURIComponent(apologyId)}?sort=${state.sort}`);
    state.apology = data.apology;
    state.comments = data.comments;
    renderApology();
    renderComments();
    if (keepScroll) window.scrollTo(0, y);
  } catch (err) {
    if (err.status === 404) {
      document.getElementById('main').replaceChildren(
        el('h1', { text: 'This apology is not here' }),
        el('p', { class: 'muted', text: 'It may have been removed, or the link may be wrong.' }),
        el('a', { href: '/', text: 'See all apologies' }),
      );
      return;
    }
    status.replaceChildren(el('div', { class: 'form-error', role: 'alert' }, err.message, ' ',
      el('button', { type: 'button', class: 'btn btn-quiet', text: 'Try again', onclick: () => load() })));
  }
}

// ---------- sorting ----------
document.querySelectorAll('[data-sort]').forEach((b) =>
  b.addEventListener('click', () => {
    if (state.sort === b.dataset.sort) return;
    state.sort = b.dataset.sort;
    document.querySelectorAll('[data-sort]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    load({ keepScroll: true });
  }),
);

// ---------- report dialog ----------
const dialog = document.getElementById('report-dialog');
const reportError = document.getElementById('report-error');
function openReport(c) {
  state.reportTarget = c;
  reportError.textContent = '';
  document.getElementById('report-note').value = '';
  dialog.querySelectorAll('input[name=reason]').forEach((i) => (i.checked = false));
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}
function closeReport() {
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}
document.getElementById('report-cancel').addEventListener('click', closeReport);
document.getElementById('report-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const reason = dialog.querySelector('input[name=reason]:checked')?.value;
  if (!reason) {
    reportError.textContent = 'Please choose a reason.';
    return;
  }
  const btn = document.getElementById('report-submit');
  btn.disabled = true;
  btn.replaceChildren(el('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Sending…');
  try {
    const r = await api(`/api/comments/${encodeURIComponent(state.reportTarget.id)}/report`, {
      method: 'POST', body: { reason, note: document.getElementById('report-note').value },
    });
    closeReport();
    toast(r.message);
    if (reason === 'self_harm') toast('Thank you. If you are worried about someone, or about yourself, please reach out to a local crisis line.');
    load({ keepScroll: true });
  } catch (err) {
    reportError.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send report';
  }
});

// ---------- start ----------
(async () => {
  try {
    state.config = await api('/api/config');
  } catch (err) {
    document.getElementById('comments-status').replaceChildren(el('div', { class: 'form-error', role: 'alert', text: err.message }));
    return;
  }
  document.getElementById('report-reasons').append(
    ...Object.entries(state.config.reportReasons).map(([k, v]) =>
      el('label', {}, el('input', { type: 'radio', name: 'reason', value: k }), v)),
  );
  load();
})();
