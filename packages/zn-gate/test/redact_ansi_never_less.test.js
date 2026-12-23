'use strict';
process.env.ZN_STATS = 'off';

// Reading escape sequences must never mask less, or block less, than before they were read:
//  - a value with a CSI cut off by the next escape is still masked (a terminal drops the cut-off CSI);
//  - a match that runs on across an escape does not eat the name of the next secret;
//  - differential: on random texts, every value the redaction masks with the escape views off stays masked;
//  - injection: a grid of escape forms around a known phrase, every text blocked except a fixed list that the
//    rules before this change also allowed;
//  - wrapCut reads a number of characters linear in the text (many coloured keys, one per line).
// All values are invented.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const rules = require('../lib/rules');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const E = '\x1b';
const ZW = '\u200b';
const JWT = 'eyJER8DCpOPmhGh2b4Fe9aBs5Qf.eyJSLIraNG1OtWD6dC3CheFczy7.iZkz2dYXKhM7elAfyp0DGtonaxcLu1';
const BEARER = '8hUnk9mn4n6LgFarmt6XWzaRYd4PGDE3e7uZkPI3';

const ROWS = {
  csi_cut_quoted: ['api_key: "MlkxQNg' + E + '[' + E + '[31m?25h74JsjQXCbuz8paJsb"', ['MlkxQNg', '74JsjQXCbuz8paJsb']],
  csi_cut_assign: ['api_key=MlkxQNg' + E + '[' + E + '[31m?25h74JsjQXCbuz8paJsb', ['MlkxQNg', '74JsjQXCbuz8paJsb']],
  csi_cut_params: ['api_key: "IdO' + E + '[37' + E + '[0mSbAjcJ4HUpQXW7kPIDip"', ['SbAjcJ4HUpQXW7kPIDip']],
  aws_csi_cut: ['k AKIAZ3X7' + E + '[3' + E + '[0mK9P2M5N8B4C6 end', ['AKIAZ3X7', 'K9P2M5N8B4C6']],
  jwt_then_bearer: [JWT + E + '[0mAuthorization: Bearer ' + BEARER, [JWT.slice(0, 20), BEARER]],
  jwt_then_bearer_two_sgr: [JWT + E + '[0m' + E + '[32mAuthorization: Bearer ' + BEARER, [JWT.slice(0, 20), BEARER]],
};

for (const [name, [text, values]] of Object.entries(ROWS)) {
  test('redactSecrets masks it: ' + name, () => {
    const out = rules.redactSecrets(text).sanitized;
    for (const v of values) assert.ok(!out.includes(v), JSON.stringify(out));
  });
}

test('the JWT and the bearer token keep their own masks and the name between them', () => {
  const out = rules.redactSecrets(ROWS.jwt_then_bearer[0]).sanitized;
  assert.ok(out.includes('Authorization: Bearer '), out);
});

test('zn scan --format json finds and masks every value of the rows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-scan-never-less-'));
  try {
    fs.writeFileSync(path.join(dir, 'notes.env'), Object.values(ROWS).map(([t]) => t).join('\n') + '\n');
    const r = spawnSync(process.execPath, [CLI, 'scan', dir, '--format', 'json'], { encoding: 'utf8', env: { ...process.env, ZN_LOCAL_ONLY: 'true' } });
    assert.equal(r.status, 1, r.stderr + r.stdout.slice(0, 300));
    for (const [, values] of Object.values(ROWS)) for (const v of values) assert.ok(!r.stdout.includes(v), v);
    assert.ok(JSON.parse(r.stdout).total_secrets >= Object.keys(ROWS).length + 1, r.stdout.slice(0, 300));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A seeded generator of texts: secrets of several formats, escape forms, invisible characters and line breaks.
let seed = 20261202;
function rnd(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % n;
}
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const fake = (n, a = ALNUM) => Array.from({ length: n }, () => a[rnd(a.length)]).join('');
const MAKERS = [
  () => 'AKIA' + fake(16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'),
  () => 'ghp_' + fake(36),
  () => 'npm_' + fake(36),
  () => 'sk_live_' + fake(24),
  () => 'eyJ' + fake(24) + '.eyJ' + fake(24) + '.' + fake(30),
  () => 'api_key=' + fake(20),
  () => 'Authorization: Bearer ' + fake(40),
  () => 'password: "' + fake(14) + '"',
];
const BITS = [E + '[0m', E + '[31m', E + '[', E + '[3', E + ']0;t\x07', E + ']0;t', E, '\u009b', '\u009d', '\\u001b[0m', ZW, '\n', ' ', ': ', '='];

function corpus(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const parts = [];
    for (let k = 0; k < 2 + rnd(4); k++) {
      parts.push(rnd(3) ? MAKERS[rnd(MAKERS.length)]() : fake(1 + rnd(8)));
      for (let j = 0; j < rnd(3); j++) parts.push(BITS[rnd(BITS.length)]);
    }
    out.push(parts.join(''));
  }
  return out;
}

// The tokens of a text: maximal runs of characters a secret is made of.
const tokens = (t) => (t.match(/[A-Za-z0-9_\-.]{12,}/g) || []);

test('differential: every token masked with the escape views off stays masked with them on', () => {
  const bad = [];
  for (const t of corpus(3000)) {
    const base = rules.withoutEscapeViews(() => rules.redactSecrets(t).sanitized);
    const fix = rules.redactSecrets(t).sanitized;
    for (const tok of tokens(t)) if (!base.includes(tok) && fix.includes(tok)) bad.push(JSON.stringify(t) + ' -> ' + tok);
  }
  assert.deepEqual(bad.slice(0, 5), [], bad.length + ' tokens masked before and shown now');
});

const grid = require('./fixtures/escape_injection_grid');
test('injection grid: every text blocked except the fixed list the earlier rules also allowed', () => {
  const allowed = [];
  grid.texts().forEach((t, i) => { if (rules.evaluate(t).verdict !== 'block') allowed.push(i); });
  assert.deepEqual(allowed, grid.ALLOWED);
});

function colouredLines(n) {
  const lines = [];
  for (let i = 0; i < n; i++) {
    lines.push('src/f' + i + '.env:3:KEY=' + E + '[01;31m' + E + '[K' + 'AKIA' + String(1000000000000000 + i * 7919).replace(/[0189]/g, 'Q') + E + '[m' + E + '[K');
  }
  return lines.join('\n');
}

test('wrapCut reads a number of characters linear in the text (coloured keys, one per line)', () => {
  for (const n of [1000, 4000]) {
    const text = colouredLines(n);
    rules.wrapCutStats.chars = 0;
    const out = rules.redactSecrets(text).sanitized;
    assert.ok(!/AKIA[0-9Q]{16}/.test(out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')), 'keys masked');
    assert.ok(rules.wrapCutStats.chars <= 2 * text.length, n + ' lines: ' + rules.wrapCutStats.chars + ' characters read for ' + text.length);
  }
});
