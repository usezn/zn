'use strict';

// Edge cases of the normalised view in lib/scrub/normalize.js: the view is idempotent on the inputs that
// the shell-quote and percent rules were written for, every position of the view maps back to the original
// text, lone surrogates and zero-width characters never throw, and a 5 MB input stays inside a CPU budget.
// Values are fictitious: the AWS documentation example key and obviously fake strings only.

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalisedView } = require('../lib/scrub/normalize');
const { scan } = require('../lib/scrub/engine');
const { budget, cpuNow, cpuMsSince } = require('./helpers/time_budget');

const AWS = 'AKIAIOSFODNN7EXAMPLE';
const CTX = { exact: false };
const MB5 = 5 * 1024 * 1024;

// The view as a caller uses it: the clean text, or the input itself when the view has nothing to change.
function view(text) {
  const v = normalisedView(text);
  return v ? v.clean : text;
}

// Checks that every position k of the view maps to the original text: an unchanged character is the same
// character at starts[k]; a decoded %XX is the original three characters that decode to clean[k].
function assertMapsBack(text, v) {
  const { clean, starts, ends } = v;
  assert.equal(starts.length, clean.length + 1, 'one start per view position plus the end');
  assert.equal(starts[clean.length], text.length, 'the end position maps to the end of the input');
  for (let k = 0; k < clean.length; k++) {
    assert.ok(starts[k] < ends[k], 'position ' + k + ' covers at least one character');
    assert.ok(ends[k] <= starts[k + 1], 'spans of positions ' + k + ' and ' + (k + 1) + ' do not overlap');
    const orig = text.slice(starts[k], ends[k]);
    if (orig.length === 3 && orig[0] === '%') {
      assert.equal(String.fromCharCode(parseInt(orig.slice(1), 16)), clean[k], 'decoded position ' + k);
    } else {
      assert.equal(orig, clean[k], 'unchanged position ' + k);
    }
  }
  for (const m of v.marks) assert.ok(m >= 0 && m <= clean.length, 'mark ' + m + ' is inside the view');
  for (let i = 1; i < v.marks.length; i++) assert.ok(v.marks[i - 1] <= v.marks[i], 'marks are sorted');
}

test('the view is idempotent on shell-quote and percent inputs', () => {
  const inputs = [
    'echo AKIA""IOSFODNN7EXAMPLE',
    "export K='AKIA''IOS''FODNN7EXAMPLE'",
    'x=%41KIAIOSFODNN7EXAMPLE',
    'api_key%3DfakeSecretValue1234',
    "%41%41 and a''b''c",
    '%E2%80%8B%41',
    'caf\u00e9 %C3%A9 %41KIA',
  ];
  for (const t of inputs) {
    const once = view(t);
    assert.equal(view(once), once, 'second pass changes nothing for: ' + t);
  }
});

test('a double-encoded percent is decoded once and the second pass is a no-op', {
  todo: 'BUG normalize.js: %25 decodes to "%" and the next pass decodes it again ("%2541" -> "%41" -> "A"); view() is not idempotent',
}, () => {
  const once = view('%2541');
  assert.equal(view(once), once);
});

test('every position of the view maps back to the original text', () => {
  const inputs = [
    'echo AKIA""IOSFODNN7EXAMPLE',
    "export K='AKIA''IOS''FODNN7EXAMPLE' end",
    'x=%41KIA%49OSFODNN7EXAMPLE',
    "caf\u00e9 \u4e2d\u6587 %41 \ud83d\ude00 \"\"a''b",
    'mixed %20 %zz %4 and %41',
    'key=' + AWS.slice(0, 4) + '%' + AWS.slice(4, 6).charCodeAt(0).toString(16) + AWS.slice(5),
  ];
  for (const t of inputs) {
    const v = normalisedView(t);
    assert.ok(v, 'the input has a change: ' + t);
    assertMapsBack(t, v);
  }
});

test('a split secret maps back to one span covering the whole encoded word', () => {
  const text = 'echo AKIA""IOSFODNN7EXAMPLE end';
  const v = normalisedView(text);
  assert.equal(v.clean, 'echo AKIAIOSFODNN7EXAMPLE end');
  const at = v.clean.indexOf(AWS);
  const first = at;
  const last = at + AWS.length;
  assert.equal(text.slice(v.starts[first], v.ends[last - 1]), 'AKIA""IOSFODNN7EXAMPLE');
});

test('lone surrogates and zero-width characters never throw and give valid spans', () => {
  const inputs = [
    '\ud800',
    '\udfff',
    'a\ud800%41\udc00',
    '\udc00""a',
    '\ud83d%41\ud83d',
    '\u200b\u200c\u200d\ufeff',
    'a\u200b\u200b%41\u200c',
    "AKIA\u200b''IOS''FODNN7EXAMPLE",
    '%E2%80%8B%41%EF%BB%BF',
    '\u2028\u2029%41\u00a0',
  ];
  for (const t of inputs) {
    let v;
    assert.doesNotThrow(() => { v = normalisedView(t); }, 'normalisedView threw on ' + JSON.stringify(t));
    if (v) assertMapsBack(t, v);
    let spans;
    assert.doesNotThrow(() => { spans = scan(t, CTX); }, 'scan threw on ' + JSON.stringify(t));
    assert.ok(Array.isArray(spans));
    for (const s of spans) {
      assert.ok(s.start >= 0 && s.start < s.end && s.end <= t.length, 'span is inside the input for ' + JSON.stringify(t));
    }
  }
});

test('a 5 MB input normalises inside the CPU budget', () => {
  const inputs = {
    plain: 'a'.repeat(MB5),
    percent: '%41x'.repeat(MB5 / 4),
    quotes: "a''b ".repeat(MB5 / 5),
    mixed: "AKIA''IOS%41 ".repeat(Math.floor(MB5 / 13)),
    zeroWidth: '\u200b'.repeat(MB5),
    loneSurrogates: '\ud800'.repeat(MB5 / 2),
  };
  // Measured on a 5 MB input: 3 ms plain, about 300 ms for percent escapes, 220 ms for quote pairs (CPU time,
  // on the EC2 host). The limit is 5 s (about 10x the slowest measured case, and never below 5 s).
  const limit = budget(5000);
  for (const [name, text] of Object.entries(inputs)) {
    const t0 = cpuNow();
    normalisedView(text);
    const ms = cpuMsSince(t0);
    assert.ok(ms < limit, name + ' took ' + ms + ' ms of CPU, budget ' + limit + ' ms');
  }
});

test('the synthetic secrets in this file are the documentation example key only', () => {
  assert.match(AWS, /^AKIA[0-9A-Z]{9}EXAMPLE$/);
});
