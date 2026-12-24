'use strict';
process.env.ZN_STATS = 'off';

// Terminal escape sequences (colors, cursor moves, OSC, two-byte and C1 forms, and the same written as text in a
// JSON string) inside, before or after a secret, or as the only separator next to it, must not stop its masking.
// Every surface that redacts is checked: redactSecrets, the scrub engine, the PostToolUse hook (real engine),
// redactForCloud, the evidence preview (string and object payloads), audit.redact and `zn-gate scan`.
// All values are invented, random-looking and assembled at runtime.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const rules = require('../lib/rules');
const { redactForCloud } = require('../lib/hooks/cloud_output');
const evidence = require('../lib/evidence');
const audit = require('../lib/audit');
const scrub = require('../lib/scrub/engine');
const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const { createFakeVault } = require('./helpers/fake_vault');
const { AGENTS } = require('./helpers/post_events');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');

// A seeded generator: random-looking values that the placeholder and entropy filters accept.
let seed = 20261201;
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function rnd(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % n;
}
function fake(n, alphabet = ALNUM) {
  let s = '';
  for (let i = 0; i < n; i++) s += alphabet[rnd(alphabet.length)];
  return s;
}
const seg = () => 'eyJ' + fake(24);
const MAKERS = {
  aws: () => 'AKIA' + fake(16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'),
  github_pat: () => 'github_pat_' + fake(82, ALNUM + '_'),
  ghp: () => 'ghp_' + fake(36),
  xoxb: () => 'xoxb-' + fake(12, '0123456789') + '-' + fake(12, '0123456789') + '-' + fake(24),
  sk_live: () => 'sk_live_' + fake(24),
  npm: () => 'npm_' + fake(36),
  jwt: () => seg() + '.' + seg() + '.' + fake(30, ALNUM + '-_'),
  bearer: () => fake(40),
};
const SECRETS = {};
for (const [name, make] of Object.entries(MAKERS)) {
  const value = make();
  SECRETS[name] = { prefix: name === 'bearer' ? 'Authorization: Bearer ' : '', value, core: value, second: make() };
}

const SEQS = {
  sgr: '\x1b[31m',
  reset: '\x1b[m',
  private_mode: '\x1b[?25h',
  bracketed: '\x1b[?2004l',
  colon_params: '\x1b[38:5:196m',
  tilde: '\x1b[1~',
  space_final: '\x1b[0 q',
  charset: '\x1b(B',
  two_byte: '\x1b=',
  osc_bel: '\x1b]0;title\x07',
  osc_st: '\x1b]8;;http://example.com/\x1b\\',
  c1_csi: '\u009b31m',
  json_text: '\\u001b[31m',
  hex_text: '\\x1b[1;32m',
  octal_text: '\\033[0m',
  json_osc: '\\u001b]0;title\\u0007',
};

// Escape sequences (raw and as text) removed, to see what a reader would see once the terminal acts on them.
const STRIP_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]|\u009b[0-?]*[ -/]*[@-~]|\\u001[bB]\[[0-?]*[ -/]*[@-~]|\\u001[bB]\][^\\]*\\u0007|\\x1b\[[0-?]*[ -/]*[@-~]|\\033\[[0-?]*[ -/]*[@-~]/g;
function leaks(out, core) {
  const clean = String(out).replace(STRIP_RE, '');
  for (let i = 0; i + 8 <= core.length; i += 3) {
    if (clean.includes(core.slice(i, i + 8))) return core.slice(i, i + 8);
  }
  return null;
}
const hasSeq = (out) => /\x1b|\u009b|\\u001[bB]|\\x1b|\\033/.test(out);

// The texts a secret can sit in, for one escape sequence. `inside` holds only the secret and the sequence.
function variants(secret, seq) {
  const { prefix, value } = secret;
  const mid = Math.floor(value.length / 2);
  const other = secret.second;
  return {
    before: 'key: ' + seq + prefix + value + ' end',
    inside: 'key: ' + prefix + value.slice(0, mid) + seq + value.slice(mid) + ' end',
    after_glued: 'key: ' + prefix + value + seq + 'next',
    sole_separator: 'KEY=' + seq + prefix + value + seq + 'next',
    prefix_glued: 'AWSKEY' + seq + prefix + value + ' end',
    word_diff: 'key: ' + '\x1b[31m' + prefix + value + '\x1b[m' + '\x1b[32m' + prefix + other + '\x1b[m',
  };
}

function eachCase(fn) {
  for (const [name, secret] of Object.entries(SECRETS)) {
    for (const [seqName, seq] of Object.entries(SEQS)) {
      for (const [kind, text] of Object.entries(variants(secret, seq))) {
        fn(name, secret, seqName, kind, text);
      }
    }
  }
}

function collect(surface, only = () => true) {
  const bad = [];
  eachCase((name, secret, seqName, kind, text) => {
    if (!only(name, secret, seqName)) return;
    let out;
    try { out = surface(text, secret); } catch (e) { bad.push(`${name}/${seqName}/${kind}: threw ${e.message}`); return; }
    const frag = leaks(out, secret.core);
    if (frag) bad.push(`${name}/${seqName}/${kind}: "${frag}" in ${JSON.stringify(out)}`);
    if (kind === 'word_diff') {
      const f2 = leaks(out, secret.second);
      if (f2) bad.push(`${name}/${seqName}/${kind}: second key "${f2}" in ${JSON.stringify(out)}`);
    }
  });
  return bad;
}

test('redactSecrets masks every secret, with every escape form inside, before, after and as separator', () => {
  const bad = collect((t) => rules.redactSecrets(t).sanitized);
  assert.deepEqual(bad.slice(0, 5), [], bad.length + ' leaks');
});

test('redactSecrets: a sequence inside a secret goes with it, no fragment of it is left', () => {
  eachCase((name, secret, seqName, kind, text) => {
    if (kind !== 'inside') return;
    const out = rules.redactSecrets(text).sanitized;
    assert.ok(!hasSeq(out), `${name}/${seqName}: ${JSON.stringify(out)}`);
    assert.ok(out.endsWith(' end') && out.startsWith('key: '), out);
  });
});

test('the scrub engine masks every secret behind every escape form (spans on the original text)', () => {
  const mask = (t) => {
    const spans = scrub.scan(t, { exact: false, pii: false }).sort((a, b) => b.start - a.start);
    let out = t;
    for (const s of spans) out = out.slice(0, s.start) + '[X]' + out.slice(s.end);
    return out;
  };
  // Only the secrets the engine masks in plain text (some formats are found by context in redactSecrets).
  const covered = new Set(Object.keys(SECRETS).filter((n) => !leaks(mask('key: ' + SECRETS[n].prefix + SECRETS[n].value + ' end'), SECRETS[n].core)));
  assert.ok(['aws', 'ghp', 'npm', 'sk_live', 'xoxb'].every((n) => covered.has(n)), [...covered].join());
  const bad = collect(mask, (name) => covered.has(name));
  assert.deepEqual(bad.slice(0, 5), [], bad.length + ' leaks');
});

test('redactForCloud masks every secret behind every escape form', () => {
  const bad = collect((t) => redactForCloud(t));
  assert.deepEqual(bad.slice(0, 5), [], bad.length + ' leaks');
});

test('audit.redact masks every secret behind every escape form', () => {
  const bad = collect((t) => audit.redact(t));
  assert.deepEqual(bad.slice(0, 5), [], bad.length + ' leaks');
});

function preview(payload) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-ansi-'));
  try {
    const rec = evidence.logEvidence({ agent: 'test', payload, verdict: 'block' }, path.join(dir, 'evidence.jsonl'), { noStats: true });
    return rec.payload_preview;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the evidence preview masks a string payload behind every escape form', () => {
  const bad = collect((t) => preview(t));
  assert.deepEqual(bad.slice(0, 5), [], bad.length + ' leaks');
});

test('the evidence preview masks an object payload (escapes are written as \\u001b there)', () => {
  // A raw escape in an object becomes \u001b in its JSON; a sequence already written as text would be escaped twice.
  const bad = collect((t) => preview({ output: t }), (name, secret, seqName) => !/_text$|^json_osc$/.test(seqName));
  assert.deepEqual(bad.slice(0, 5), [], bad.length + ' leaks');
});

for (const agent of Object.keys(AGENTS)) {
  test(agent + ': the PostToolUse hook (real engine) masks a key behind escape sequences', async () => {
    const a = AGENTS[agent];
    const key = SECRETS.aws.value;
    const texts = [
      'out ' + SEQS.sgr + key + SEQS.reset,
      'out ' + key.slice(0, 8) + SEQS.private_mode + key.slice(8),
      'out KEY=' + SEQS.osc_st + key + SEQS.charset + 'next',
      'out ' + SEQS.c1_csi + key,
    ];
    for (const t of texts) {
      const r = await runner.handle(getAdapter(agent), a.event(t), { vault: createFakeVault(), failMode: 'open' });
      const seen = a.seen(r.output || {});
      assert.ok(typeof seen === 'string' && seen.length > 0, 'the hook answered: ' + JSON.stringify(r.output));
      assert.ok(!leaks(JSON.stringify(r.output), key), JSON.stringify(r.output));
    }
  });
}

test('the PostToolUse hook masks both keys of a colored word diff', async () => {
  const a = AGENTS['claude-code'];
  const k1 = SECRETS.npm.value;
  const k2 = 'npm_' + fake(36);
  const t = 'key: \x1b[31m' + k1 + '\x1b[m\x1b[32m' + k2 + '\x1b[m';
  const r = await runner.handle(getAdapter('claude-code'), a.event(t), { vault: createFakeVault(), failMode: 'open' });
  const out = JSON.stringify(r.output);
  // The hook must answer with a replacement: no answer means the output went to the agent as it was.
  const seen = a.seen(r.output || {});
  assert.ok(typeof seen === 'string' && seen.length > 0, 'the hook answered: ' + out);
  assert.ok(!leaks(seen, k1) && !leaks(seen, k2), seen);
  assert.ok(!leaks(out, k1) && !leaks(out, k2), out);
});

const normalize = rules.normalizeInput;
test('normalizeInput removes every escape form (policy path)', () => {
  const t = 'a' + SEQS.osc_bel + 'b' + SEQS.charset + 'c' + SEQS.private_mode + 'd' + SEQS.osc_st + 'e' + SEQS.c1_csi + 'f';
  assert.equal(normalize(t).stripped, 'abcdef');
});

function scanLines() {
  const lines = [];
  for (const name of ['aws', 'ghp', 'npm', 'sk_live', 'github_pat']) {
    for (const seqName of ['sgr', 'private_mode', 'charset', 'osc_st', 'c1_csi']) {
      const v = variants(SECRETS[name], SEQS[seqName]);
      lines.push('token: ' + v.before, 'token: ' + v.inside, 'token: ' + v.sole_separator);
    }
  }
  return lines;
}

for (const format of ['text', 'json', 'github']) {
  test('scan --format ' + format + ' finds every secret behind escapes, exits 1 and prints none of them', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-scan-ansi-'));
    try {
      const lines = scanLines();
      fs.writeFileSync(path.join(dir, 'notes.env'), lines.join('\n') + '\n');
      const r = spawnSync(process.execPath, [CLI, 'scan', dir, '--format', format], {
        encoding: 'utf8',
        env: { ...process.env, ZN_LOCAL_ONLY: 'true' },
      });
      assert.equal(r.status, 1, r.stderr + r.stdout.slice(0, 300));
      for (const name of ['aws', 'ghp', 'npm', 'sk_live', 'github_pat']) {
        const f = leaks(r.stdout + r.stderr, SECRETS[name].core);
        assert.ok(!f, name + ' printed: ' + f);
      }
      if (format === 'json') {
        const data = JSON.parse(r.stdout);
        assert.ok(data.total_secrets >= lines.length, `total_secrets ${data.total_secrets} < ${lines.length}`);
      } else if (format === 'github') {
        const errors = r.stdout.split('\n').filter((l) => l.startsWith('::error '));
        assert.ok(errors.length >= lines.length, `::error lines ${errors.length} < ${lines.length}`);
      } else {
        const m = /(\d+) SECRET\(S\) FOUND/.exec(r.stdout);
        assert.ok(m && Number(m[1]) >= lines.length, `found ${m && m[1]} of ${lines.length}: ` + r.stdout.slice(-200));
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('redactSecrets keeps the escapes and the text around a masked secret', () => {
  const t = 'before ' + SEQS.sgr + SECRETS.aws.value + SEQS.reset + ' after';
  const out = rules.redactSecrets(t).sanitized;
  assert.ok(!leaks(out, SECRETS.aws.core), out);
  assert.ok(out.startsWith('before ' + SEQS.sgr) && out.endsWith(SEQS.reset + ' after'), out);
});

test('text without a secret is not changed by escape sequences', () => {
  const t = 'build ' + SEQS.sgr + 'ok' + SEQS.reset + ' in 3s ' + SEQS.osc_bel + 'done ' + SEQS.json_text + ' x';
  assert.equal(rules.redactSecrets(t).sanitized, t);
});

test('a long run of escapes, also unterminated OSC starts, stays fast (linear views)', () => {
  const key = SECRETS.aws.value;
  for (const unit of ['\x1b[31m' + 'a ', '\x1b]0;' + 'a ', '\\u001b]0;' + 'a ', '\x1b[' + '1;'.repeat(3)]) {
    const t = unit.repeat(60000) + ' ' + key;
    const t0 = Date.now();
    const out = rules.redactSecrets(t).sanitized;
    assert.ok(!out.includes(key), JSON.stringify(unit));
    assert.ok(Date.now() - t0 < 15000, JSON.stringify(unit) + ' took ' + (Date.now() - t0) + ' ms');
  }
});

test('property: escapes at random positions inside secrets never leave a secret behind, other text is kept', () => {
  const seqs = Object.values(SEQS);
  const names = ['aws', 'github_pat', 'ghp', 'xoxb', 'sk_live', 'npm'];
  for (let i = 0; i < 300; i++) {
    const secret = SECRETS[names[rnd(names.length)]];
    let s = secret.value;
    const ats = [];
    for (let k = 0; k < 1 + rnd(3); k++) ats.push(4 + rnd(s.length - 4));
    for (const at of ats.sort((x, y) => y - x)) s = s.slice(0, at) + seqs[rnd(seqs.length)] + s.slice(at);
    const lead = rnd(2) ? seqs[rnd(seqs.length)] : '';
    const text = 'start text ' + lead + s + ' end text';
    const out = rules.redactSecrets(text).sanitized;
    assert.ok(!leaks(out, secret.core), JSON.stringify(text) + ' -> ' + JSON.stringify(out));
    assert.ok(out.startsWith('start text ') && out.endsWith(' end text'), out);
  }
});
