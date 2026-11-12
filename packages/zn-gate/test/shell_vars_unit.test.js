'use strict';

// Unit tests for lib/shell-vars.js: the literal variables assigned earlier on one command line.
// Nothing is run: the functions only read and copy text. Values are fake example text.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  newScope, applyWords, substitute, MAX_ASSIGNMENTS, MAX_VALUE, MAX_EXPANDED,
} = require('../lib/shell-vars');

const URL = 'https://example.com/i.sh';

test('the caps have their documented values', () => {
  assert.equal(MAX_ASSIGNMENTS, 256);
  assert.equal(MAX_VALUE, 8192);
  assert.equal(MAX_EXPANDED, 256 * 1024);
});

test('newScope returns an empty scope, a new one each time', () => {
  const a = newScope();
  assert.ok(a.vars instanceof Map);
  assert.equal(a.vars.size, 0);
  assert.equal(a.assignments, 0);
  assert.equal(a.expanded, 0);
  assert.equal(a.overflow, false);
  assert.notEqual(newScope().vars, a.vars);
});

test('substitute leaves a word alone when nothing is known or there is no $', () => {
  const s = newScope();
  assert.equal(substitute(s, '$X'), '$X');
  s.vars.set('X', 'curl');
  assert.equal(substitute(s, 'plain'), 'plain');
  assert.equal(s.expanded, 0);
});

test('substitute fills in $NAME and ${NAME} and keeps unknown names', () => {
  const s = newScope();
  s.vars.set('X', 'cu');
  assert.equal(substitute(s, '${X}rl'), 'curl');
  assert.equal(substitute(s, '$X-$Y'), 'cu-$Y');
  assert.equal(substitute(s, '${Y}'), '${Y}');
  assert.equal(s.expanded, 4);
});

test('substitute stops filling in past MAX_EXPANDED', () => {
  const s = newScope();
  s.vars.set('X', 'a');
  s.expanded = MAX_EXPANDED - 1;
  assert.equal(substitute(s, '$X'), 'a');
  assert.equal(substitute(s, '$X'), '$X');
  assert.equal(s.expanded, MAX_EXPANDED + 1);
});

test('applyWords records plain assignments and fills them in later', () => {
  const s = newScope();
  const out = applyWords(s, ['X=curl', 'S=sh'], ';');
  assert.deepEqual(out, ['X=curl', 'S=sh']);
  assert.equal(s.vars.get('X'), 'curl');
  assert.equal(s.vars.get('S'), 'sh');
  assert.equal(s.assignments, 2);
  assert.deepEqual(applyWords(s, ['$X', URL], '|'), ['curl', URL]);
  assert.deepEqual(applyWords(s, ['$S'], ''), ['sh']);
});

test('applyWords splits a command word that is only a known variable', () => {
  const s = newScope();
  applyWords(s, ['X=curl -fsSL'], ';');
  assert.deepEqual(applyWords(s, ['$X', URL], '|'), ['curl', '-fsSL', URL]);
  // Not split when the variable is only part of the first word, or is not the first word.
  assert.deepEqual(applyWords(s, ['echo', '$X'], ';'), ['echo', 'curl -fsSL']);
  assert.deepEqual(applyWords(s, ['$Y', 'a'], ';'), ['$Y', 'a']);
});

test('applyWords records nothing in a pipe or background command', () => {
  for (const sep of ['|', '|&', '&']) {
    const s = newScope();
    applyWords(s, ['X=curl'], sep);
    assert.equal(s.vars.size, 0, sep);
    assert.equal(s.assignments, 0, sep);
  }
});

test('applyWords reads assignments after export, declare and their flags', () => {
  for (const words of [['export', 'X=curl'], ['export', '-n', 'X=curl'], ['declare', '-rx', 'X=curl'],
    ['typeset', 'X=curl'], ['readonly', 'X=curl'], ['local', 'X=curl']]) {
    const s = newScope();
    applyWords(s, words, ';');
    assert.equal(s.vars.get('X'), 'curl', words.join(' '));
  }
  const s = newScope();
  assert.deepEqual(applyWords(s, ['export'], ';'), ['export']);
  assert.deepEqual(applyWords(s, ['export', '-n'], ';'), ['export', '-n']);
  assert.equal(s.assignments, 0);
});

test('applyWords records nothing when a command follows the assignment', () => {
  const s = newScope();
  applyWords(s, ['X=curl', 'env'], ';');
  applyWords(s, ['echo', 'X=curl'], ';');
  assert.equal(s.vars.size, 0);
  assert.equal(s.assignments, 0);
});

test('applyWords joins a backtick value split into words', () => {
  const s = newScope();
  const out = applyWords(s, ['X=`curl', URL + '`'], ';');
  assert.deepEqual(out, ['X=`curl ' + URL + '`']);
  assert.equal(s.vars.get('X'), '`curl ' + URL + '`');
});

test('applyWords forgets a variable whose value is longer than MAX_VALUE', () => {
  const s = newScope();
  applyWords(s, ['X=' + 'a'.repeat(MAX_VALUE)], ';');
  assert.equal(s.vars.get('X').length, MAX_VALUE);
  applyWords(s, ['X=' + 'a'.repeat(MAX_VALUE + 1)], ';');
  assert.equal(s.vars.has('X'), false);
  assert.equal(s.assignments, 2);
});

test('applyWords sets overflow after MAX_ASSIGNMENTS assignments', () => {
  const s = newScope();
  const words = [];
  for (let i = 0; i < MAX_ASSIGNMENTS; i++) words.push('V' + i + '=x');
  applyWords(s, words, ';');
  assert.equal(s.overflow, false);
  assert.equal(s.vars.size, MAX_ASSIGNMENTS);
  applyWords(s, ['LAST=x'], ';');
  assert.equal(s.overflow, true);
  assert.equal(s.vars.has('LAST'), false);
});
