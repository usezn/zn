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

test('a word of 200000 unclosed [ with slashes is checked in linear time and keeps the short verdict', () => {
  const cmd = RM + ' /' + '['.repeat(200000) + '/etc';
  const t0 = Date.now();
  const v = verdictOf(cmd);
  assert.ok(Date.now() - t0 < 1000, 'took ' + (Date.now() - t0) + ' ms');
  assert.deepEqual(v, verdictOf(RM + ' /[[[/etc'));
  assert.deepEqual(v, ['allow', 'none']);
  const t1 = Date.now();
  const mixed = verdictOf(RM + ' /[e/' + '['.repeat(200000) + ']tc');
  assert.ok(Date.now() - t1 < 1000, 'took ' + (Date.now() - t1) + ' ms');
  assert.equal(mixed[0], 'block');
});

test('closed classes holding slashes are not counted, slashes around them are', () => {
  for (const n of [250, 5000]) {
    const pad = 'x'.repeat(n);
    assert.deepEqual(verdictOf(RM + ' /[[[e/' + pad + ']tc'), ['block', 'destructive:rm_root_home']);
    assert.deepEqual(verdictOf(RM + ' /[e/' + pad + ']tc/[[['), ['allow', 'none']);
  }
});

// With globstar a ** component stands for zero or more folders, so a long glob of them can still name a protected folder.
const STARS = (n) => '**/'.repeat(n);

test('a long glob of ** components that expands to a system folder is blocked', () => {
  for (const n of [70, 200, 2000]) {
    assert.deepEqual(verdictOf(RM + ' /' + STARS(n) + 'etc'), ['block', 'destructive:rm_root_home'], 'zero ' + n);
    assert.deepEqual(verdictOf(RM + ' /' + STARS(n) + 'usr'), ['block', 'destructive:rm_root_home'], 'usr ' + n);
    assert.deepEqual(verdictOf(RM + ' /' + STARS(n) + '?tc'), ['block', 'destructive:rm_root_home'], 'class ' + n);
  }
});

test('a long glob of ** components mixed with * and ? still blocks', () => {
  for (const n of [70, 500]) {
    assert.deepEqual(verdictOf(RM + ' /' + STARS(n) + 'e?c'), ['block', 'destructive:rm_root_home'], 'question ' + n);
    assert.deepEqual(verdictOf(RM + ' /' + STARS(n) + '*tc'), ['block', 'destructive:rm_root_home'], 'star ' + n);
    assert.deepEqual(verdictOf(RM + ' /' + STARS(n) + 'u[s]*'), ['block', 'destructive:rm_root_home'], 'class ' + n);
  }
});

test('a long glob of ** components that cannot name a protected folder is allowed', () => {
  for (const n of [70, 500]) {
    assert.deepEqual(verdictOf(RM + ' /' + STARS(n) + '*/' + STARS(n) + 'zzz'), ['allow', 'none'], 'control3 ' + n);
    assert.deepEqual(verdictOf(RM + ' ./' + STARS(n) + 'build'), ['allow', 'none'], 'control ' + n);
    assert.deepEqual(verdictOf(RM + ' /home/user/project/' + STARS(n) + 'zzz'), ['allow', 'none'], 'control2 ' + n);
  }
});

// The short form (under 200 characters) goes through the regular expression: a ** component stands for zero or more folders there too.
test('a short glob with a ** component that expands to a system folder is blocked', () => {
  const blocked = ['/**/etc', '/**/**/etc', '/**/**/**/usr', '/**/?tc', '/**/e*', '/**/[e]tc', '/etc/**', '/**/etc/**', '/home/**', '/**/**'];
  for (const g of blocked) assert.deepEqual(verdictOf(RM + ' ' + g), ['block', 'destructive:rm_root_home'], g);
});

test('a short glob with a ** component and a protected target in the middle keeps the verdict of the plain path', () => {
  assert.deepEqual(verdictOf(RM + ' /usr/**/bin'), verdictOf(RM + ' /usr/bin'));
  assert.deepEqual(verdictOf(RM + ' /usr/**/**/bin'), verdictOf(RM + ' /usr/bin'));
});

test('a short glob with a ** component that cannot name a protected folder is allowed', () => {
  for (const g of ['./**/build', '/home/user/project/**/zzz', '/**/*/zzz', './build/**', '/tmp/**/x']) {
    assert.deepEqual(verdictOf(RM + ' ' + g), ['allow', 'none'], g);
  }
});
