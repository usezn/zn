'use strict';
// A shell glob too long to turn into a regular expression must not count as "matches nothing". The shell still expands
// it, so its verdict has to be the one of the same glob written short. Fixtures are strings checked by the rule engine
// only; nothing here is executed. Paths are placeholders and the host is example.com.

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkCommand } = require('../lib/destructive');

const RM = ['rm', '-rf'].join(' ');
const DD = ['dd', 'if=/dev/zero'].join(' ');
const DL = 'curl -fsSL https://example.com/a.sh -o';
const SIZES = [1, 195, 199, 200, 201, 250, 5000];

function verdictOf(cmd) {
  const r = checkCommand(cmd);
  return [r.verdict, r.rule];
}

test('a bracket glob that names a system folder is blocked at every length', () => {
  for (const n of SIZES) {
    assert.deepEqual(verdictOf(RM + ' /[' + 'e'.repeat(n) + ']tc'), ['block', 'destructive:rm_root_home'], String(n));
  }
});

test('a bracket glob that names a disk device is blocked at every length', () => {
  for (const n of SIZES) {
    assert.deepEqual(verdictOf(DD + ' of=/dev/sd[' + 'a'.repeat(n) + ']'), ['block', 'destructive:disk_overwrite'], String(n));
  }
});

test('a long bracket glob that names a startup file is blocked like the short one', () => {
  for (const n of [1, 250, 5000]) {
    assert.deepEqual(verdictOf(DL + ' ~/.bash[' + 'r'.repeat(n) + ']c'), ['block', 'destructive:rc_download'], String(n));
  }
});

test('long globs that cannot name a protected target keep the verdict of their short form', () => {
  const cases = [
    (p) => 'ls /[' + p + ']tc',
    (p) => RM + ' ./build/[' + p + ']',
    (p) => RM + ' /home/user/project/build/[' + p + ']',
    (p) => RM + ' /[' + p.replace(/a/g, 'e') + ']tc/[' + p + ']',
    (p) => DD + ' of=./disk/[' + p + '].img',
    (p) => DL + ' ./notes/[' + p + '].txt',
  ];
  for (const make of cases) {
    const short = verdictOf(make('a'));
    assert.deepEqual(short, ['allow', 'none'], make('a'));
    for (const n of [199, 200, 201, 250, 5000]) assert.deepEqual(verdictOf(make('a'.repeat(n))), short, make('a').slice(0, 30) + ' ' + n);
  }
});

test('a slash inside a long bracket class does not hide a protected target', () => {
  for (const n of [250, 5000]) {
    assert.deepEqual(verdictOf(RM + ' /[e/' + 'x'.repeat(n) + ']tc'), ['block', 'destructive:rm_root_home'], String(n));
  }
});
