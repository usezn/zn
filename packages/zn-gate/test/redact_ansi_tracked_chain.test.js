'use strict';
process.env.ZN_STATS = 'off';

// The tracked redaction chain keeps its place when a step rewrites only part of what an earlier step wrote (a
// match that ends inside an earlier replacement). Rows with glued assignments and one escape, and a differential on
// seeded glued assignments against the same surface with the escape views off: redactSecrets, redactScanSecrets,
// redactForCloud and audit.redact. All values are invented.

const test = require('node:test');
const assert = require('node:assert/strict');

const rules = require('../lib/rules');
const audit = require('../lib/audit');
const { redactForCloud } = require('../lib/hooks/cloud_output');

const E = '\x1b';
const DB = 'Xq7Lw2ZpX9vRt4KdHs3Nb8YcTq5Wz1LpMn6Jk0Gf4Ds=';
const SK = 'Ab3dE5fG7hJ9kL2mN4pQ6rS8tU0vW2';
const STRIPE = 'sk_' + 'test_' + 'Zy9Xw8Vu7Ts6Rq5Po4Nm3Lk2Ji1H';
const ROWS = {
  db_secret_stripe: ['DB_PASSWORD=' + DB + "secret_key = '" + SK + "'" + E + '[0m ' + STRIPE + ' end', [DB.slice(0, 40), SK, STRIPE]],
  db_secret_stripe_bold: [E + '[1mDB_PASSWORD=' + DB + "secret_key = '" + SK + "' " + STRIPE + ' end', [DB.slice(0, 40), SK, STRIPE]],
};

function shown(out, values) {
  for (const v of values) for (let i = 0; i + 10 <= v.length; i++) if (out.includes(v.slice(i, i + 10))) return v.slice(i, i + 10);
  return null;
}

const SURFACES = {
  redactSecrets: (t) => rules.redactSecrets(t).sanitized,
  redactScanSecrets: (t) => rules.redactScanSecrets(t).sanitized,
  redactForCloud: (t) => redactForCloud(t),
  'audit.redact': (t) => audit.redact(t),
};

for (const [name, [text, values]] of Object.entries(ROWS)) {
  for (const [surface, f] of Object.entries(SURFACES)) {
    test(surface + ' masks every value of ' + name, () => {
      const base = rules.withoutEscapeViews(() => f(text));
      const out = f(text);
      assert.equal(shown(out, values.filter((v) => shown(base, [v]) === null)), null, JSON.stringify(out));
      assert.ok(out.endsWith(' end'), 'the text after the masks keeps its place: ' + JSON.stringify(out));
    });
  }
}

// Seeded glued assignments: names and values one after another with no separator, one escape somewhere.
let seed = 31337;
function rnd(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % n;
}
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const fake = (n, a = ALNUM) => Array.from({ length: n }, () => a[rnd(a.length)]).join('');
const PIECES = [
  () => ['DB_PASSWORD=', fake(43) + '='],
  () => ["secret_key = '", fake(30), "'"],
  () => ['api_key=', fake(20)],
  () => ['"token": "', fake(22), '"'],
  () => ['password: ', fake(18)],
  () => ['', 'sk_' + 'test_' + fake(26)],
  () => ['', 'ghp_' + fake(36)],
  () => ['', 'AKIA' + fake(16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')],
  () => ['Authorization: Bearer ', fake(40)],
  () => [' id ', '123-45-' + fake(4, '0123456789')],
  () => [' mail ', 'dev@example.com'],
];
const ESCAPES = [E + '[0m', E + '[1m', E + '[31m', E + '[0m ', ' ' + E + '[0m'];
function glued(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const parts = [];
    const values = [];
    // Half of the texts open with the shape that made the chain lose its place: a value that ends in `=` glued to a
    // quoted assignment (pieces 0 and 1), then whatever follows.
    const lead = i % 2 === 0 ? [0, 1] : [];
    for (let k = 0; k < lead.length + 1 + rnd(4); k++) {
      const [name, value, close = ''] = PIECES[k < lead.length ? lead[k] : rnd(PIECES.length)]();
      parts.push(name + value + close);
      if (value.length >= 12) values.push(value);
    }
    parts.splice(rnd(parts.length + 1), 0, ESCAPES[rnd(ESCAPES.length)]);
    out.push({ text: parts.join('') + ' end', values });
  }
  return out;
}

const TEXTS = glued(2000);
for (const [surface, f] of Object.entries(SURFACES)) {
  test('differential on glued assignments: ' + surface + ' never shows a value it masks with the escape views off', () => {
    const bad = [];
    for (const { text, values } of TEXTS) {
      const base = rules.withoutEscapeViews(() => f(text));
      const out = f(text);
      for (const v of values) if (shown(base, [v]) === null && shown(out, [v]) !== null) bad.push(JSON.stringify(text) + ' -> ' + v);
    }
    assert.deepEqual(bad.slice(0, 5), [], bad.length + ' values masked before and shown now');
  });
}
