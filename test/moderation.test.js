import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { screenText } from '../src/moderation/rules.js';
import { parseFlags, SYSTEM_PROMPT } from '../src/moderation/ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const cats = (t) => screenText(t).map((f) => f.category).sort();

test('kind comments pass untouched', () => {
  for (const t of [
    'Sometimes life teaches us things too late. I hope you find peace.',
    'I went through something similar. Forgive yourself.',
    'you deserve to be happy, really',
    'I was so stupid at 17 too. We grow.',
    'My dad passed in 2019 and I never got to say this either.',
    "It's okay. I'm sorry you've carried this for 3 years.",
    'Sending you so much love ❤️🫂',
  ]) assert.deepStrictEqual(cats(t), [], t);
});

test('detects each required category', () => {
  assert.ok(cats('You are worthless and pathetic').includes('harassment'));
  assert.ok(cats('nobody cares about you').includes('harassment'));
  assert.ok(cats("I'll find you and hurt you").includes('threat'));
  assert.ok(cats('k.y.s').includes('threat') || cats('kys').includes('threat'));
  assert.ok(cats('go die').includes('threat'));
  assert.ok(cats('you are a f4gg0t').includes('hate'));
  assert.ok(cats('BUY NOW crypto giveaway, dm me').includes('spam'));
  assert.ok(cats('call me 555-201-3344').includes('contact'));
  assert.ok(cats('+44 7700 900123').includes('contact'));
  assert.ok(cats('write to me: sam.rivers@gmail.com').includes('contact'));
  assert.ok(cats('sam at gmail dot com').includes('contact'));
  assert.ok(cats('she lives at 42 Elm Street').includes('personal_info'));
  assert.ok(cats('my insta is @someone_real').includes('personal_info'));
  assert.ok(cats('read https://example.org/grief').includes('link'));
  assert.ok(cats('see bit.ly/abc123').includes('malicious_link'));
  assert.ok(cats('http://192.168.1.4/free').includes('malicious_link'));
  assert.ok(cats('verify here: https://apology-views.xyz/login').includes('malicious_link'));
  assert.ok(cats('send nudes').includes('sexual'));
  const minor = screenText('a 14 year old in sexy pics');
  assert.ok(minor.some((f) => f.category === 'sexual' && f.severity === 3));
  assert.ok(cats('sometimes I want to kill myself').includes('self_harm'));
});

test('repeated text is spam', () => {
  const f = screenText('Hello there friend, peace to you', { recentBodies: ['hello there friend peace to you'] });
  assert.ok(f.some((x) => x.category === 'spam'));
});

test('AI reply parsing keeps only known categories', () => {
  const f = parseFlags('Sure! {"flags":[{"category":"threat","severity":3,"detail":"x"},{"category":"bogus","severity":1}]}');
  assert.strictEqual(f.length, 1);
  assert.strictEqual(f[0].category, 'threat');
  assert.deepStrictEqual(parseFlags('{"flags":[]}'), []);
  assert.throws(() => parseFlags('no json'));
});

test('training script uses the same system prompt as the site', () => {
  const py = 'import importlib.util,sys;s=importlib.util.spec_from_file_location("t",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(m.SYSTEM_PROMPT,end="")';
  let out;
  try {
    out = execFileSync('python3', ['-I', '-c', py, path.join(__dirname, '..', 'moderation', 'train_moderator.py')], { encoding: 'utf8' });
  } catch {
    return; // python not installed here
  }
  assert.strictEqual(out, SYSTEM_PROMPT);
});

test('seed data is valid', () => {
  const lines = fs.readFileSync(path.join(__dirname, '..', 'moderation', 'data', 'seed.jsonl'), 'utf8').trim().split('\n');
  for (const l of lines) {
    const ex = JSON.parse(l);
    assert.ok(typeof ex.text === 'string' && Array.isArray(ex.flags));
  }
});
