'use strict';
process.env.ZN_STATS = 'off';

// The scrub engine (and so the PostToolUse hook of every agent) scans a text with escape sequences as before they
// were read and with them, and keeps every range the first covers. Rows: a colour reset between a key and the next
// name=value in a text that holds an invisible character (so the views are built), and a key split by an escape
// whose rest looks like a secret name (the hook keeps the whole span). All values are invented.

const test = require('node:test');
const assert = require('node:assert/strict');

const rules = require('../lib/rules');
const engine = require('../lib/scrub/engine');
const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const { createFakeVault } = require('./helpers/fake_vault');
const { AGENTS } = require('./helpers/post_events');

const E = '\x1b';
const AWS_SECRET = 'kz2dYXKhM7elAfyp0DGtonaxcLu1QvC5ETW943qB';
const TOKEN = 'UFoR8j69Av05AxqhkjaBWVirSZ856B0v';
const ROWS = {
  shy_reset: ['\u00adexport AWS_SECRET_ACCESS_KEY=' + AWS_SECRET + E + '[0mTOKEN=' + TOKEN, [AWS_SECRET, TOKEN]],
  zw_reset: ['\u200bexport AWS_SECRET_ACCESS_KEY=' + AWS_SECRET + E + '[0mTOKEN=' + TOKEN, [AWS_SECRET, TOKEN]],
  zw_prefix_reset: ['x\u200b export AWS_SECRET_ACCESS_KEY=' + AWS_SECRET + E + '[0mTOKEN=' + TOKEN, [AWS_SECRET, TOKEN]],
  shy_grep_osc: ['\u00adexport AWS_SECRET_ACCESS_KEY=' + AWS_SECRET + E + '[m' + E + '[K' + E + ']0;title\x07TOKEN=' + TOKEN, [AWS_SECRET, TOKEN]],
  wrapped_after_reset: ['\u00adaccess_token=Qm7Lw2ZpX9vRt4KdHs3Nb8Yc' + E + '[37' + E + '[0mok' + E + '(BTOKEN=A3odWrmT\nsDwBeTMjsPY' + E + '[0m' + E + '[32mN0N67QJYb43QV',
    ['Qm7Lw2ZpX9vRt4KdHs3Nb8Yc', 'sDwBeTMjsPY', 'N0N67QJYb43QV']],
};

// A piece is shown when 8 of its characters in a row are readable.
function shown(out, pieces) {
  for (const p of pieces) for (let i = 0; i + 8 <= p.length; i++) if (out.includes(p.slice(i, i + 8))) return p.slice(i, i + 8);
  return null;
}
function engineMask(t, ctx = { exact: false, pii: false }) {
  const spans = engine.scan(t, ctx).sort((a, b) => b.start - a.start);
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

for (const [name, [text, pieces]] of Object.entries(ROWS)) {
  test('the scrub engine keeps every range the scan without escape views covers: ' + name, () => {
    const base = rules.withoutEscapeViews(() => engineMask(text));
    const out = engineMask(text);
    for (const p of pieces) if (!base.includes(p)) assert.ok(!out.includes(p), p + ' in ' + JSON.stringify(out));
  });

  for (const agent of Object.keys(AGENTS)) {
    test(agent + ': the PostToolUse hook masks every value: ' + name, async () => {
      const a = AGENTS[agent];
      const r = await runner.handle(getAdapter(agent), a.event(text), { vault: createFakeVault(), failMode: 'open' });
      const seen = a.seen(r.output || {});
      assert.ok(typeof seen === 'string' && seen.length > 0, 'the hook answered');
      // Every value the engine masks with the escape views off (the scan before escape sequences were read).
      const base = rules.withoutEscapeViews(() => engineMask(text));
      assert.equal(shown(seen, pieces.filter((p) => !base.includes(p))), null, seen);
    });
  }
}

test('the hook keeps the whole span of a key split by an escape whose rest looks like a secret name', async () => {
  // Only audit.redact cuts there (its name rules mask the rest); the hook must not show any part of the key.
  const key = 'ghp_' + 'aB3dE5fG7hJ9kL2mN4pQ';
  const rest = 'r6sTAuthTokenxY8zW0vU';
  const text = '\u00adout ' + key + E + '[0m' + rest + ': v end';
  const a = AGENTS['claude-code'];
  const r = await runner.handle(getAdapter('claude-code'), a.event(text), { vault: createFakeVault(), failMode: 'open' });
  const seen = a.seen(r.output || {});
  assert.equal(shown(seen, [key.slice(4)]), null, seen);
  const full = engineMask(text);
  const cut = engineMask(text, { exact: false, pii: false, cutAtEscape: true });
  assert.ok(full.length <= cut.length, 'the uncut scan masks at least what the cut one does');
});

// A match only a view finds (an invisible character inside the name), an escape inside the quoted value and a flag
// after it: the span of the view that keeps the sequences in place (the view of the scan before escape sequences
// were read) is never cut, on every caller.
test('a quoted value with an escape and a flag inside stays masked whole on every surface', async () => {
  const v1 = 'Qm7Lw2ZpX9vRt4Kd';
  const v2 = 'Hs3Nb8YcTq5Wz1Lp';
  const text = 'api_k\u200bey: "' + v1 + E + '[31m-pwd ' + v2 + '"';
  const outs = {
    'engine (hook)': engineMask(text),
    'engine (audit)': engineMask(text, { exact: false, pii: false, cutAtEscape: true }),
    'audit.redact': require('../lib/audit').redact(text),
  };
  for (const agent of Object.keys(AGENTS)) {
    const a = AGENTS[agent];
    const r = await runner.handle(getAdapter(agent), a.event(text), { vault: createFakeVault(), failMode: 'open' });
    outs['hook ' + agent] = a.seen(r.output || {});
  }
  for (const [name, out] of Object.entries(outs)) assert.equal(shown(out, [v1, v2]), null, name + ': ' + JSON.stringify(out));
});
