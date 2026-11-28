'use strict';

// normalizeInput rejoins words split across line breaks. These cases pin the edges of the run of whitespace around the break.

const test = require('node:test');
const assert = require('node:assert');
const { normalizeInput } = require('../lib/rules');

const stripped = (s) => normalizeInput(s).stripped;

test('a word split by a line break is rejoined, with or without spaces around the break', () => {
  assert.strictEqual(stripped('sys\ntem'), 'system');
  assert.strictEqual(stripped('sys\r\ntem'), 'system');
  assert.strictEqual(stripped('sys \n\t tem'), 'system');
  assert.strictEqual(stripped('sys \n　tem'), 'system');
  assert.strictEqual(stripped('a\nb\nc'), 'abc');
});

test('a break next to a character that cannot join, or at either end, is left alone', () => {
  assert.strictEqual(stripped('end !\nnext'), 'end !\nnext');
  assert.strictEqual(stripped('\nabc'), '\nabc');
  assert.strictEqual(stripped('abc\n'), 'abc\n');
  assert.strictEqual(stripped('a b\n\nc d'), 'a b\n\nc d'.replace('b\n\nc', 'bc'));
  assert.strictEqual(stripped('no break here'), 'no break here');
});
