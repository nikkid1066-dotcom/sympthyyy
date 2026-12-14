// Turn moderators' decisions into training data for train_moderator.py.
//   node moderation/export_decisions.js > moderation/data/decisions.jsonl
// Approved comments become "no flags" examples; removed comments keep their
// screening flags (or "harassment" if none were recorded). Hidden and pending
// comments are skipped, since no final decision was made. Removed comments
// have their text wiped, so only those kept as hidden first are exported.
// For the live Cloudflare site, first download the database:
//   npx wrangler d1 export sympathy --remote --output=data/cloud.sql
//   sqlite3 data/cloud.db < data/cloud.sql   (then DB_FILE=data/cloud.db node moderation/export_decisions.js)
process.removeAllListeners('warning');
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const file = process.env.DB_FILE || path.join(here, '..', 'data', 'sympathy.db');
const db = new DatabaseSync(file, { readOnly: true });
const rows = db.prepare("SELECT body, status, flags, hidden_reason FROM comments WHERE reviewed_at IS NOT NULL AND status IN ('approved','hidden')").all();
for (const r of rows) {
  if (r.status === 'hidden' && r.hidden_reason !== 'Hidden by a moderator') continue;
  const flags = r.status === 'approved' ? [] : JSON.parse(r.flags).filter((f) => !String(f.detail).startsWith('AI:'));
  if (r.status === 'hidden' && !flags.length) flags.push({ category: 'harassment', severity: 2 });
  process.stdout.write(`${JSON.stringify({ text: r.body, flags: flags.map(({ category, severity }) => ({ category, severity })) })}\n`);
}
