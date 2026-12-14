
// Optional AI screening through any OpenAI-compatible chat endpoint. It is
// built for a model served by Unsloth (Desktop or `unsloth studio`, which
// serve /v1/chat/completions on port 8888 by default), ideally the moderation
// model fine-tuned with moderation/train_moderator.py.
//
// The AI can only add flags. It never approves something the rules held.

import { CATEGORIES } from './rules.js';

const SYSTEM_PROMPT = `You screen anonymous comments left under public apologies on a site where strangers comfort strangers.
Return only JSON: {"flags":[{"category":"<one of: ${Object.keys(CATEGORIES).join(', ')}>","severity":<0-3>,"detail":"<short reason>"}]}
Return {"flags":[]} for a kind, supportive or neutral comment, including sad or honest ones.
severity 0: needs a caring human look (e.g. self_harm); 1: hold for review; 2: abusive; 3: threats or sexual content involving minors.
Flag: hate speech, harassment or insults, threats, spam or promotion, personal information (names, addresses, handles), phone numbers or emails, links, sexual or exploitative content.`;

// env: Worker bindings or process.env
function aiConfig(env = {}) {
  const url = env.MODERATION_AI_URL; // e.g. http://127.0.0.1:8888/v1 or an Unsloth Cloudflare tunnel URL
  if (!url) return null;
  return {
    url: url.replace(/\/+$/, ''),
    model: env.MODERATION_AI_MODEL || 'sympathy-moderator',
    key: env.MODERATION_AI_KEY || '',
    timeoutMs: Number(env.MODERATION_AI_TIMEOUT_MS || 6000),
  };
}

function parseFlags(text) {
  const match = String(text).match(/\{[\s\S]*\}/);
  if (!match) throw new Error('no JSON in model reply');
  const data = JSON.parse(match[0]);
  if (!Array.isArray(data.flags)) throw new Error('model reply has no flags array');
  return data.flags
    .filter((f) => f && CATEGORIES[f.category])
    .map((f) => ({
      category: f.category,
      severity: Math.max(0, Math.min(3, Number(f.severity) || 1)),
      detail: `AI: ${String(f.detail || CATEGORIES[f.category]).slice(0, 120)}`,
    }));
}

// Returns { flags, ok }. ok is false when the model could not be reached or
// answered badly, so the caller can choose to hold the comment.
async function screenWithAI(text, cfg) {
  if (!cfg) return { flags: [], ok: true, used: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs);
  try {
    const res = await fetch(`${cfg.url}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.key ? { Authorization: `Bearer ${cfg.key}` } : {}),
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0,
        max_tokens: 200,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: text },
        ],
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return { flags: parseFlags(data.choices?.[0]?.message?.content ?? ''), ok: true, used: true };
  } catch (err) {
    console.warn(`[moderation] AI screening unavailable: ${err.message}`);
    return { flags: [], ok: false, used: true };
  } finally {
    clearTimeout(timer);
  }
}

export { screenWithAI, parseFlags, aiConfig, SYSTEM_PROMPT };
