'use strict';
const { api, el, toast, timeEl, plural } = window.S;

async function loadApologies() {
  const status = document.getElementById('list-status');
  const list = document.getElementById('apologies');
  try {
    const { apologies } = await api('/api/apologies');
    list.replaceChildren(
      ...apologies.map((a) =>
        el('li', {},
          el('a', { class: 'card', href: `/a/${encodeURIComponent(a.id)}` },
            el('p', { class: 'apology-quote', text: a.body }),
            el('div', { class: 'apology-meta' },
              timeEl(a.created_at),
              el('span', { text: a.comment_count ? plural(a.comment_count, 'kind word', 'kind words') : a.comments_enabled ? 'No comments yet' : 'Comments closed' }),
            ),
          ),
        ),
      ),
    );
    status.textContent = apologies.length ? '' : 'No apologies yet. If you have one to share, you can leave it above.';
    status.hidden = !!apologies.length;
  } catch (err) {
    status.textContent = err.message;
  }
}

function setupForm() {
  const form = document.getElementById('apology-form');
  const ta = document.getElementById('apology-body');
  const counter = document.getElementById('apology-counter');
  const btn = document.getElementById('apology-submit');
  const error = document.getElementById('apology-error');
  const max = Number(ta.maxLength);
  const update = () => {
    const n = ta.value.trim().length;
    counter.textContent = `${ta.value.length} / ${max}`;
    btn.disabled = n < 10;
  };
  ta.addEventListener('input', update);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    btn.disabled = true;
    const label = btn.textContent;
    btn.replaceChildren(el('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Sharing…');
    try {
      const r = await api('/api/apologies', { method: 'POST', body: { body: ta.value } });
      ta.value = '';
      if (r.status === 'published') {
        location.href = `/a/${encodeURIComponent(r.id)}`;
        return;
      }
      toast('Thank you. Your apology is waiting for a gentle review before it appears.');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      btn.textContent = label;
      update();
    }
  });
  update();
}

setupForm();
loadApologies();
