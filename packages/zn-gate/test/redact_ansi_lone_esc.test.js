'use strict';
process.env.ZN_STATS = 'off';
// A lone ESC (not starting a complete sequence), or its written forms, inside a key or right before it, an ESC
// followed by an ordinary letter or digit of the key, and an incomplete CSI or OSC at the end of the text:
// the secret is still masked. Invented random-looking values.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rules = require('../lib/rules');
const evidence = require('../lib/evidence');
const audit = require('../lib/audit');
const scrub = require('../lib/scrub/engine');
const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const { createFakeVault } = require('./helpers/fake_vault');
const { AGENTS } = require('./helpers/post_events');

const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
let seed = 4242;
const fake = (n) => { let s = ''; for (let i = 0; i < n; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; s += A[seed % A.length]; } return s; };
const TOKENS = [['ghp', 'ghp_' + fake(36)], ['npm', 'npm_' + fake(36)], ['aws', 'AKIA' + fake(16).toUpperCase()], ['sk', 'sk_live_' + fake(24)]];
// ESC raw, then the text forms (JSON \u001b, \x1b, octal \033).
const ESCS = ['\x1b', '\\u001b', '\\x1b', '\\033'];
const survives = (out, t) => { for (let i = 0; i + 8 <= t.length; i += 3) if (out.includes(t.slice(i, i + 8))) return t.slice(i, i + 8); return null; };

function texts(t) {
  const out = [];
  for (const e of ESCS) {
    out.push('k ' + e + t + ' e');
    for (const off of [1, 4, 8, 9, 12, t.length - 1]) out.push('k ' + t.slice(0, off) + e + t.slice(off) + ' e');
  }
  for (const tail of ['\x1b[', '\x1b]0;x', '\\u001b[', '\\u001b]0;x', '\x1b[1;']) out.push('k ' + t + ' e ' + tail);
  for (const tail of ['\x1b[', '\x1b]0;x']) out.push('k ' + t.slice(0, 9) + '\x1b' + t.slice(9) + tail);
  return out;
}
function check(surface) {
  const bad = [];
  for (const [n, t] of TOKENS) for (const text of texts(t)) {
    const o = surface(text);
    const f = survives(o, t);
    if (f) bad.push(n + ': ' + f + ' in ' + JSON.stringify(o));
  }
  assert.deepEqual(bad.slice(0, 4), [], bad.length + ' leaks');
}

test('redactSecrets: lone ESC, ESC before a key letter, incomplete sequences at the end', () => check((t) => rules.redactSecrets(t).sanitized));
test('audit.redact: same', () => check(audit.redact));
test('the scrub engine: same', () => {
  const mask = (t) => { let o = t; for (const s of scrub.scan(t, { exact: false, pii: false }).sort((a, b) => b.start - a.start)) o = o.slice(0, s.start) + '[X]' + o.slice(s.end); return o; };
  const bad = [];
  for (const [n, t] of TOKENS) {
    if (survives(mask('k ' + t + ' e'), t)) continue; // formats the engine does not find in plain text
    for (const text of texts(t)) { const f = survives(mask(text), t); if (f) bad.push(n + ': ' + f + ' in ' + JSON.stringify(text)); }
  }
  assert.deepEqual(bad.slice(0, 4), [], bad.length + ' leaks');
});
test('evidence preview, string payload: same', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-lone-'));
  try { check((t) => evidence.logEvidence({ agent: 't', payload: t, verdict: 'block' }, path.join(dir, 'e.jsonl'), { noStats: true }).payload_preview); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('PostToolUse hook (real engine): a lone ESC inside a key', async () => {
  const a = AGENTS['claude-code'];
  const t = TOKENS[0][1];
  for (const text of ['out ' + t.slice(0, 8) + '\x1b' + t.slice(8), 'out \x1b' + t]) {
    const r = await runner.handle(getAdapter('claude-code'), a.event(text), { vault: createFakeVault(), failMode: 'open' });
    // The hook must answer with a replacement: no answer means the output went to the agent as it was.
    const seen = a.seen(r.output || {});
    assert.ok(typeof seen === 'string' && seen.length > 0, 'the hook answered: ' + JSON.stringify(r.output));
    assert.ok(!survives(seen, t), seen);
    assert.ok(!survives(JSON.stringify(r.output), t), JSON.stringify(r.output));
  }
});
test('plain text with a lone ESC and no secret is unchanged', () => {
  const t = 'a \x1b b \x1b[ c';
  assert.equal(rules.redactSecrets(t).sanitized, t);
});

// A key cut in two by a line break is joined by the rules; color codes around or inside the pieces must not stop
// that. `at` is where the break cuts the key.
const CUT = { ghp: 'ghp_' + 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW2xY4zA6', aws: 'AKIA' + 'Z3X7K9P2M5N8B4C6' };
const RED = '\x1b[31m';
const OFF = '\x1b[0m';

for (const [name, key] of Object.entries(CUT)) {
  test('a key cut by a line break and a color code is masked: ' + name, () => {
    const cutRules = require('../lib/rules');
    const cutScan = require('../lib/scrub/engine');
    const cutAudit = require('../lib/audit');
    for (const at of [6, 12, key.length - 4]) {
      const [a, b] = [key.slice(0, at), key.slice(at)];
      for (const text of [
        `k ${RED}${a}\n${b} end`,
        `k ${RED}${a}${OFF}\n${RED}${b}${OFF} end`,
        `k ${a.slice(0, 5)}${RED}${a.slice(5)}\n${b} end`,
        `k ${a}\r\n${RED}${b} end`,
        `password: "${RED}${a}\n${b}"`,
      ]) {
        let scanned = text;
        for (const s of cutScan.scan(text, { exact: false, pii: false }).sort((x, y) => y.start - x.start)) scanned = scanned.slice(0, s.start) + '[M]' + scanned.slice(s.end);
        for (const out of [cutRules.redactSecrets(text).sanitized, cutRules.redactScanSecrets(text).sanitized, cutAudit.redact(text), scanned]) {
          const shown = out.replace(/\x1b\[[0-9;]*m|[\r\n]/g, '');
          for (let i = 0; i + 8 <= key.length; i++) assert.ok(!shown.includes(key.slice(i, i + 8)), JSON.stringify([text, out]));
          assert.ok(!text.endsWith(' end') || out.endsWith(' end'), JSON.stringify(out));
        }
      }
    }
  });
}
