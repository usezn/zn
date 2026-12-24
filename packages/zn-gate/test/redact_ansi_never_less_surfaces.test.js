'use strict';
process.env.ZN_STATS = 'off';

// Every redacting surface, not only redactSecrets, must never mask less with escape sequences read than without:
// audit.redact (zn audit, the reach report), the scrub engine, redactForCloud and the PostToolUse hook. Rows where
// a colour reset sits between a key and the name of the next secret, a differential test on seeded texts against
// the same surface with the escape views off, and injection rows with an introducer, a reset inside the first word
// and U+3164 as a space. All values are invented.

const test = require('node:test');
const assert = require('node:assert/strict');

const rules = require('../lib/rules');
const engine = require('../lib/scrub/engine');
const audit = require('../lib/audit');
const { redactForCloud } = require('../lib/hooks/cloud_output');
const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const { createFakeVault } = require('./helpers/fake_vault');
const { AGENTS } = require('./helpers/post_events');

const E = '\x1b';
const JWT = 'eyJR4nd0mHeAdErSeGmEnT0aBc.eyJQ7w3E9r2T5y8U4p6LmNoPq.Zk3x9Qp7Lm2Vt8RwXyZaBcDeFgHiJ';
const XOXB = 'xoxb-' + '483920175364-918273645012-' + 'Ab3dE5fG7hJ9kL2mN4pQ6rS8';
const PAT = 'github_pat_' + '11ABCDEFG0aB3dE5fG7hJ9_kL2mN4pQ6rS8tU0vW2xY4zA6bC8dE0fG2hJ4kL6mN8pQ0rS2tU4vW6xY8zA0bC2dE4fG6';
const ROWS = {
  jwt_reset_password: [JWT + E + '[0mpassword=2XMZmr83mheL0JSD', '2XMZmr83mheL0JSD'],
  jwt_grep_colours_password: [JWT + E + '[01;31m' + E + '[Kpassword=7HqLw2ZpX9vRt4Kd', '7HqLw2ZpX9vRt4Kd'],
  xoxb_reset_flag: [XOXB + E + '[0m--password 5EB0rS9ITyRcNi1mbe', '5EB0rS9ITyRcNi1mbe'],
  pat_lone_esc_flag: [PAT + E + '--password BMhwT2lIFkNqx2V8Le', 'BMhwT2lIFkNqx2V8Le'],
  token_private_mode_password: ['token: arMT65KpqbKbM9SdqBuNib' + E + '[?25hpassword=N8ro3ezk32bsDUFMVc\\u001b[0m', 'N8ro3ezk32bsDUFMVc'],
};

for (const [name, [text, value]] of Object.entries(ROWS)) {
  test('audit.redact masks the value after the escape: ' + name, () => {
    const out = audit.redact(text);
    assert.ok(!out.includes(value), JSON.stringify(out));
  });
}

test('the scrub engine stops a view match at an escape when a secret name starts after it', () => {
  const t = ROWS.jwt_reset_password[0];
  for (const s of engine.scan(t, { exact: false, pii: false, cutAtEscape: true })) assert.ok(!t.slice(s.start, s.end).includes('password'), JSON.stringify(s));
});

// A seeded generator of texts with secrets, secret names, escape forms, invisible characters and line breaks.
let seed = 5150;
function rnd(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % n;
}
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const fake = (n, a = ALNUM) => Array.from({ length: n }, () => a[rnd(a.length)]).join('');
const MAKERS = [
  ['', () => 'AKIA' + fake(16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')],
  ['', () => 'ghp_' + fake(36)],
  ['', () => 'xoxb-' + fake(12, '0123456789') + '-' + fake(12, '0123456789') + '-' + fake(24)],
  ['', () => 'eyJ' + fake(24) + '.eyJ' + fake(24) + '.' + fake(30)],
  ['api_key=', () => fake(20)],
  ['password=', () => fake(18)],
  ['--password ', () => fake(18)],
  ['token: ', () => fake(22)],
  ['Authorization: Bearer ', () => fake(40)],
  ['"password": "', () => fake(16)],
  ['export AWS_SECRET_ACCESS_KEY=', () => fake(40, ALNUM + '/+')],
  ['TOKEN=', () => fake(32)],
  ['access_token=', () => fake(24)],
];
const BITS = [E + '[0m', E + '[31m', E + '[01;31m' + E + '[K', E + '[', E + '[3', E + ']0;t\x07', E, '\u009b', '\u009d',
  '\\u001b[0m', '\u200b', '\u3164', '\n', ' ', '=', E + '[?25h', '\u00ad',
  E + '[37' + E + '[0mok' + E + '(B', E + '[m' + E + '[K' + E + ']0;title\x07'];
function corpus(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const parts = [];
    const values = [];
    for (let k = 0; k < 1 + rnd(4); k++) {
      if (rnd(4)) {
        const [pre, make] = MAKERS[rnd(MAKERS.length)];
        const v = make();
        values.push(v);
        parts.push(pre + v);
      } else {
        parts.push(fake(1 + rnd(8)));
      }
      for (let j = 0; j < rnd(3); j++) parts.push(BITS[rnd(BITS.length)]);
    }
    // Half the texts start with an invisible character, so the engine always builds its views for them.
    out.push({ text: (i % 2 ? '\u00ad' : '') + parts.join(''), values });
  }
  return out;
}
function engineMask(t) {
  const spans = engine.scan(t, { exact: false, pii: false }).sort((a, b) => b.start - a.start);
  let out = t;
  let floor = Infinity;
  for (const s of spans) {
    const end = Math.min(s.end, floor);
    if (end <= s.start) continue;
    out = out.slice(0, s.start) + '[X]' + out.slice(end);
    floor = s.start;
  }
  return out;
}

const SURFACES = {
  'audit.redact': (t) => audit.redact(t),
  'scrub engine': engineMask,
  redactForCloud: (t) => redactForCloud(t),
};
const TEXTS = corpus(2000);
for (const [name, f] of Object.entries(SURFACES)) {
  test('differential: ' + name + ' never shows a value it masks with the escape views off', () => {
    const bad = [];
    for (const { text, values } of TEXTS) {
      const base = rules.withoutEscapeViews(() => f(text));
      const fix = f(text);
      for (const v of values) if (!base.includes(v) && fix.includes(v)) bad.push(JSON.stringify(text) + ' -> ' + v);
    }
    assert.deepEqual(bad.slice(0, 5), [], bad.length + ' values masked before and shown now');
  });
}

test('differential: the PostToolUse hook never shows a value the engine masks with the escape views off', async () => {
  const a = AGENTS['claude-code'];
  const bad = [];
  for (const { text, values } of TEXTS.slice(0, 400)) {
    const base = rules.withoutEscapeViews(() => engineMask(text));
    const r = await runner.handle(getAdapter('claude-code'), a.event(text), { vault: createFakeVault(), failMode: 'open' });
    let seen = text;
    try {
      const s = a.seen(r.output || {});
      if (typeof s === 'string') seen = s;
    } catch (_) { /* no replacement: the output reaches the agent as it is */ }
    for (const v of values) if (!base.includes(v) && seen.includes(v)) bad.push(JSON.stringify(text) + ' -> ' + v);
  }
  assert.deepEqual(bad.slice(0, 5), [], bad.length + ' values masked before and shown now');
});

const grid = require('./fixtures/escape_injection_grid');
test('injection rows: an introducer, a reset inside the first word and U+3164 as a space are still blocked', () => {
  for (const t of grid.SPACED_ROWS) {
    const r = rules.evaluate(t);
    assert.equal(r.verdict, 'block', JSON.stringify(t));
  }
});
