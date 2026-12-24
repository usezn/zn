'use strict';
process.env.ZN_STATS = 'off';

// An OSC sequence (with its body) is deleted from the view without escape sequences. A value that only the view
// without invisible characters can join (split by a zero-width character, or wrapped over two lines) must still be
// masked when it sits inside an OSC body, or after an OSC opener that has no terminator: the matching also reads the
// view with the sequences left in place, so it never masks less than before escape sequences were handled.
// Every surface: the PostToolUse hook (real engine), redactSecrets and the scrub engine. Invented values.

const test = require('node:test');
const assert = require('node:assert/strict');

const rules = require('../lib/rules');
const scrub = require('../lib/scrub/engine');
const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const { createFakeVault } = require('./helpers/fake_vault');
const { AGENTS } = require('./helpers/post_events');

const ZW = '\u200b';
const GHP = 'ghp_' + 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW2xY4zA6';
const AWS = 'AKIA' + 'Q7W3E9R2T5Y8U4P6';
const zw = (v) => v.slice(0, 12) + ZW + v.slice(12);
const wrapped = (v) => v.slice(0, 10) + '\n' + v.slice(10);

// [name, text, the pieces of the value as they appear in the text]
const ROWS = [
  ['osc_cut_off_then_zw_key', '\x1b]0;title\nkey: ' + zw(GHP) + ' end', [GHP.slice(0, 12), GHP.slice(12)]],
  ['c1_osc_cut_off_then_zw_key', 'a \u009d b\nkey: ' + zw(GHP) + ' end', [GHP.slice(0, 12), GHP.slice(12)]],
  ['osc_cut_off_then_wrapped_key', '\x1b]0;title\nkey: ' + wrapped(AWS), [AWS.slice(0, 10), AWS.slice(10)]],
  ['misdecoded_quote_then_wrapped_key', '\u00e2\u20ac\u009d\nkey: ' + wrapped(AWS), [AWS.slice(0, 10), AWS.slice(10)]],
  ['json_osc_cut_off_then_zw_key', '\\u001b]0;title key ' + zw(GHP) + ' end', [GHP.slice(0, 12), GHP.slice(12)]],
  ['zw_key_in_osc_title', '\x1b]0;' + zw(GHP) + '\x07 end', [GHP.slice(0, 12), GHP.slice(12)]],
  ['zw_key_in_osc8_link', '\x1b]8;;https://example.com/?t=' + zw(GHP) + '\x1b\\link\x1b]8;;\x1b\\ end', [GHP.slice(0, 12), GHP.slice(12)]],
  ['zw_key_in_c1_osc', '\u009d0; key ' + zw(GHP) + ' \u009c end', [GHP.slice(0, 12), GHP.slice(12)]],
];

// A piece is shown when any 8 of its characters are still in the output.
function shown(out, pieces) {
  for (const p of pieces) {
    for (let i = 0; i + 8 <= p.length; i += 2) if (out.includes(p.slice(i, i + 8))) return p.slice(i, i + 8);
  }
  return null;
}

function scrubMask(text) {
  const spans = scrub.scan(text, { exact: false, pii: false }).sort((a, b) => b.start - a.start);
  let out = text;
  let floor = Infinity;
  for (const s of spans) {
    const end = Math.min(s.end, floor);
    if (end <= s.start) continue;
    out = out.slice(0, s.start) + '[X]' + out.slice(end);
    floor = s.start;
  }
  return out;
}

for (const [name, text, pieces] of ROWS) {
  test('redactSecrets masks a value hidden by an OSC body: ' + name, () => {
    const out = rules.redactSecrets(text).sanitized;
    assert.equal(shown(out, pieces), null, JSON.stringify(out));
  });

  test('the scrub engine masks a value hidden by an OSC body: ' + name, () => {
    const out = scrubMask(text);
    assert.equal(shown(out, pieces), null, JSON.stringify(out));
  });

  test('the PostToolUse hook (real engine) masks a value hidden by an OSC body: ' + name, async () => {
    const a = AGENTS['claude-code'];
    const r = await runner.handle(getAdapter('claude-code'), a.event(text), { vault: createFakeVault(), failMode: 'open' });
    const seen = a.seen(r.output || {});
    assert.ok(typeof seen === 'string' && seen.length > 0, 'the hook answered: ' + JSON.stringify(r.output));
    assert.equal(shown(seen, pieces), null, seen);
  });
}

test('an OSC opener with no terminator does not hide a key split after it', () => {
  // The opener is read as a lone introducer, not as a body that runs to the end of the text.
  const text = 'k ' + AWS.slice(0, 8) + '\u009d' + AWS.slice(8) + ' end';
  const out = rules.redactSecrets(text).sanitized;
  assert.equal(shown(out, [AWS.slice(0, 8), AWS.slice(8)]), null, JSON.stringify(out));
});

test('text with OSC sequences and no secret is unchanged', () => {
  const t = '\x1b]0;build title\x07ok\n\x1b]0;cut off title\nline two ' + ZW + 'x';
  assert.equal(rules.redactSecrets(t).sanitized, t);
});
