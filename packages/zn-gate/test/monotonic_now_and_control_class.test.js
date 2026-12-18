'use strict';
// monotonicNow returns numbers that never go backwards, and CONTROL_CLASS (a character class source string)
// covers the C0 control characters such as U+0000 and U+001F but not ordinary letters.

const test = require('node:test');
const assert = require('node:assert/strict');
const { monotonicNow } = require('../lib/monotonic');
const { CONTROL_CLASS } = require('../lib/invisible');

test('monotonicNow returns finite numbers', () => {
  const value = monotonicNow();
  assert.equal(typeof value, 'number');
  assert.ok(Number.isFinite(value));
});

test('two calls to monotonicNow never go backwards', () => {
  for (let i = 0; i < 1000; i++) {
    const first = monotonicNow();
    const second = monotonicNow();
    assert.equal(typeof second, 'number');
    assert.ok(second >= first, `second call ${second} is before first call ${first}`);
  }
});

test('CONTROL_CLASS is a string usable as a character class', () => {
  assert.equal(typeof CONTROL_CLASS, 'string');
  assert.doesNotThrow(() => new RegExp('[' + CONTROL_CLASS + ']'));
});

test('CONTROL_CLASS matches U+0000 and U+001F', () => {
  const re = new RegExp('^[' + CONTROL_CLASS + ']$');
  assert.ok(re.test('\u0000'));
  assert.ok(re.test('\u001F'));
});

test('CONTROL_CLASS does not match a plain letter', () => {
  const re = new RegExp('[' + CONTROL_CLASS + ']');
  assert.equal(re.test('a'), false);
  assert.equal(re.test('Z'), false);
});
