'use strict';

// The linear-time text helpers treat LF, CR, U+2028 and U+2029 as line breaks
// (so CRLF is two breaks). A tab and U+0085 (NEL) are not line breaks there.
// These tests describe the behaviour as it is today.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const lt = require('../lib/linear-text');

const SEPARATORS = [
  ['LF', '\n'],
  ['CR', '\r'],
  ['U+2028', '\u2028'],
  ['U+2029', '\u2029'],
];
const NOT_BREAKS = [
  ['tab', '\t'],
  ['U+0085', '\u0085'],
];

test('LINE_BREAKS has each separator and not tab or U+0085', () => {
  for (const [name, sep] of SEPARATORS) assert.equal(lt.LINE_BREAKS.has(sep), true, name);
  for (const [name, ch] of NOT_BREAKS) assert.equal(lt.LINE_BREAKS.has(ch), false, name);
  assert.equal(lt.LINE_BREAKS.has('\r\n'), false, 'CRLF is two characters, not one entry');
});

test('lines splits the same way at every separator', () => {
  for (const [name, sep] of SEPARATORS) {
    assert.deepEqual(lt.lines('alpha' + sep + 'beta' + sep + 'gamma'), ['alpha', 'beta', 'gamma'], name);
    assert.deepEqual(lt.lines('alpha' + sep), ['alpha', ''], name);
  }
  assert.deepEqual(lt.lines('alpha\r\nbeta'), ['alpha', '', 'beta'], 'CRLF');
  for (const [name, ch] of NOT_BREAKS) {
    assert.deepEqual(lt.lines('alpha' + ch + 'beta'), ['alpha' + ch + 'beta'], name);
  }
});

test('stripInlineComment looks only after the last separator', () => {
  for (const [name, sep] of [...SEPARATORS, ['CRLF', '\r\n']]) {
    assert.equal(lt.stripInlineComment('a # c' + sep + 'b # d'), 'a # c' + sep + 'b', name);
    assert.equal(lt.stripInlineComment('a # c' + sep + 'b'), 'a # c' + sep + 'b', name);
  }
  for (const [name, ch] of NOT_BREAKS) {
    assert.equal(lt.stripInlineComment('a # c' + ch + 'b # d'), 'a', name);
  }
});

test('znrulesValue reports the last visible character the same way for each separator', () => {
  for (const [name, sep] of [...SEPARATORS, ['CRLF', '\r\n']]) {
    assert.equal(lt.znrulesValue('secret: ' + sep), ' ', name);
    assert.equal(lt.znrulesValue('secret:\t' + sep + sep), '\t', name);
    assert.equal(lt.znrulesValue('secret:' + sep), null, name);
    assert.equal(lt.znrulesValue('secret: fake-value' + sep), 'fake-value', name);
    assert.equal(lt.znrulesValue('secret: fake' + sep + 'value'), null, name);
  }
});

test('znrulesValue keeps a tab or U+0085 inside the value', () => {
  assert.equal(lt.znrulesValue('secret: fake\tvalue'), 'fake\tvalue');
  assert.equal(lt.znrulesValue('secret: fake\u0085value'), 'fake\u0085value');
  assert.equal(lt.znrulesValue('secret: \t'), '\t');
  assert.equal(lt.znrulesValue('secret: \u0085'), '\u0085');
});
