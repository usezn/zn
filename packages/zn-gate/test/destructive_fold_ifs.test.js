'use strict';

// Direct tests for foldIfs in lib/destructive.js, which turns shell IFS
// references into a plain space so the folded command can be checked again.

const test = require('node:test');
const assert = require('node:assert/strict');
const { foldIfs } = require('../lib/destructive');

test('foldIfs replaces braced and bare IFS references with a space', () => {
  assert.equal(foldIfs('rm${IFS}-rf${IFS}/tmp/example'), 'rm -rf /tmp/example');
  assert.equal(foldIfs('rm$IFS-rf$IFS/tmp/example'), 'rm -rf /tmp/example');
  assert.equal(foldIfs('a${IFS}b$IFS'), 'a b ');
});

test('foldIfs replaces IFS expansions that use an operator', () => {
  assert.equal(foldIfs('echo${IFS:0:1}x'), 'echo x');
  assert.equal(foldIfs('echo${IFS%?}x'), 'echo x');
  assert.equal(foldIfs('echo${IFS#?}x'), 'echo x');
  assert.equal(foldIfs('echo${IFS//a/b}x'), 'echo x');
  assert.equal(foldIfs('echo${IFS^^}x'), 'echo x');
  assert.equal(foldIfs('echo${IFS,,}x'), 'echo x');
});

test('foldIfs accepts up to 32 characters after the operator', () => {
  assert.equal(foldIfs('x${IFS:' + 'a'.repeat(32) + '}y'), 'x y');
  const tooLong = 'x${IFS:' + 'a'.repeat(33) + '}y';
  assert.equal(foldIfs(tooLong), tooLong);
});

test('foldIfs leaves other variable names and unknown forms alone', () => {
  for (const s of [
    'echo $IFSX',
    'echo $IFS_VAR',
    'echo $IFS9',
    'echo ${IFSX}',
    'echo ${IFS-x}',
    'echo ${IFS:\n}',
    'echo IFS',
    'ls -la /tmp/example',
    '',
  ]) {
    assert.equal(foldIfs(s), s, JSON.stringify(s));
  }
});

test('foldIfs converts non-string input to a string', () => {
  assert.equal(foldIfs(42), '42');
  assert.equal(foldIfs(null), 'null');
  assert.equal(foldIfs(undefined), 'undefined');
  assert.equal(foldIfs({ toString: () => 'a$IFS b' }), 'a  b');
});
