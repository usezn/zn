'use strict';

// The limits and patterns exported by lib/shell-quote.js and lib/shell-vars.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { shQuote, SH_QUOTE_ESCAPE, POWERSHELL_EXE, CMD_POWERSHELL, powershellExe } = require('../lib/shell-quote');
const { MAX_ALTERNATIVES, MAX_READINGS } = require('../lib/shell-vars');

test('MAX_ALTERNATIVES and MAX_READINGS are positive integers', () => {
  for (const [name, v] of [['MAX_ALTERNATIVES', MAX_ALTERNATIVES], ['MAX_READINGS', MAX_READINGS]]) {
    assert.ok(Number.isInteger(v), name + ' is an integer');
    assert.ok(v > 0, name + ' is positive');
  }
});

test('MAX_READINGS allows at least as many readings as one variable has alternatives', () => {
  assert.ok(MAX_READINGS >= MAX_ALTERNATIVES);
});

test('POWERSHELL_EXE is a non-empty pattern that matches the names zn writes', () => {
  assert.equal(typeof POWERSHELL_EXE, 'string');
  assert.ok(POWERSHELL_EXE.length > 0);
  const re = new RegExp('^' + POWERSHELL_EXE + '$');
  assert.match(powershellExe('linux'), re);
  assert.match(CMD_POWERSHELL, re);
  assert.match('powershell.exe', re);
  assert.doesNotMatch('C:/example/powershell.exe', re);
});

test('SH_QUOTE_ESCAPE is a global pattern', () => {
  assert.ok(SH_QUOTE_ESCAPE instanceof RegExp);
  assert.ok(SH_QUOTE_ESCAPE.global);
});

// Undo shQuote(): drop the outer quotes and turn each escape back into its character.
function unquote(q) {
  assert.ok(q.startsWith("'") && q.endsWith("'"));
  return q.slice(1, -1).replace(SH_QUOTE_ESCAPE, (m) => (m === "'\"\\\\\"'" ? '\\' : m.slice(2, -2)));
}

test('a single quote inside shQuote() output appears only within SH_QUOTE_ESCAPE', () => {
  for (const s of ["it's", "'", "a''b", 'x’y', 'back\\slash', "/tmp/example dir/o'brien.txt"]) {
    const q = shQuote(s);
    assert.equal(q.slice(1, -1).replace(SH_QUOTE_ESCAPE, '').indexOf("'"), -1, q);
  }
});

test('shQuote() output round-trips through SH_QUOTE_ESCAPE', () => {
  for (const s of ['plain', "it's", "'", "a''b", 'x‘y’z‚w‛', 'back\\slash', "/tmp/example dir/o'brien.txt"]) {
    assert.equal(unquote(shQuote(s)), s);
  }
});

test('a quote is escaped as \'"\'"\'', () => {
  assert.equal(shQuote("it's"), "'it'\"'\"'s'");
});
