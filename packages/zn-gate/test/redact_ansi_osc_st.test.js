'use strict';
process.env.ZN_STATS = 'off';
// A token with an OSC sequence ended by ST (ESC backslash) or a CSI private-mode sequence inserted inside it or
// right before it, raw or JSON-escaped, is masked on the main surfaces. Invented random-looking values.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rules = require('../lib/rules');
const evidence = require('../lib/evidence');
const audit = require('../lib/audit');
const { redactForCloud } = require('../lib/hooks/cloud_output');

const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
let seed = 77;
const fake = (n) => { let s = ''; for (let i = 0; i < n; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; s += A[seed % A.length]; } return s; };
const TOKENS = [['ghp', 'ghp_' + fake(36)], ['npm', 'npm_' + fake(36)], ['aws', 'AKIA' + fake(16).toUpperCase()], ['sk', 'sk_live_' + fake(24)]];
const SEQS = ['\x1b]0;title\x1b\\','\x1b[?25l', '\x1b[?1049h'];
const esc = (s) => JSON.stringify(s).slice(1, -1); // the JSON-escaped text of a raw sequence
const survives = (out, t) => { for (let i = 0; i + 8 <= t.length; i += 3) if (out.includes(t.slice(i, i + 8))) return t.slice(i, i + 8); return null; };

function forms(t, seq) {
  const m = Math.floor(t.length / 2);
  return [
    'k ' + seq + t + ' e', 'k ' + t.slice(0, m) + seq + t.slice(m) + ' e',
    'k ' + esc(seq) + t + ' e', 'k ' + t.slice(0, m) + esc(seq) + t.slice(m) + ' e',
  ];
}
function check(surface) {
  const bad = [];
  for (const [n, t] of TOKENS) for (const seq of SEQS) for (const text of forms(t, seq)) {
    const out = surface(text);
    const f = survives(out, t);
    if (f) bad.push(n + ' ' + JSON.stringify(seq) + ': ' + f + ' in ' + JSON.stringify(out));
  }
  assert.deepEqual(bad.slice(0, 4), [], bad.length + ' leaks');
}

test('redactSecrets: OSC ended by ST and private-mode CSI, raw and JSON-escaped', () => check((t) => rules.redactSecrets(t).sanitized));
test('redactForCloud: same', () => check(redactForCloud));
test('audit.redact: same', () => check(audit.redact));

function preview(payload) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-osc-'));
  try { return evidence.logEvidence({ agent: 't', payload, verdict: 'block' }, path.join(dir, 'e.jsonl'), { noStats: true }).payload_preview; }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
test('evidence preview: string payload', () => check((t) => preview(t)));
test('evidence preview: object payload (raw sequences become JSON escapes)', () => {
  const bad = [];
  for (const [n, t] of TOKENS) for (const seq of SEQS) {
    const m = Math.floor(t.length / 2);
    for (const text of ['k ' + seq + t + ' e', 'k ' + t.slice(0, m) + seq + t.slice(m) + ' e']) {
      const f = survives(preview({ output: text }), t);
      if (f) bad.push(n + ' ' + JSON.stringify(seq) + ': ' + f);
    }
  }
  assert.deepEqual(bad, []);
});
