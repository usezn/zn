'use strict';
// ${IFS} with a modifier of any length is read as the space it expands to: rm${IFS%<40 chars>?}-rf${IFS}/etc is
// rm -rf /etc. The reading is linear, so a long line of unclosed ${IFS: stays fast. Fictitious commands; nothing is run.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkCommand, foldIfs } = require('../lib/destructive');

const LONG_MODIFIERS = ['%a?', '%' + 'a'.repeat(33) + '?', '%' + 'a'.repeat(400) + '?', ':' + '0'.repeat(35), ':0:1',
  '#' + 'x'.repeat(200), '/x/y'.repeat(30)];

test('a long ${IFS} modifier still reads as a space', () => {
  for (const mod of LONG_MODIFIERS) {
    const r = checkCommand('rm${IFS' + mod + '}-rf${IFS}/etc');
    assert.equal(r.verdict, 'block', mod);
    assert.equal(r.rule, 'destructive:rm_root_home', mod);
  }
});

test('a long ${IFS} modifier in an ordinary command stays allowed', () => {
  for (const mod of LONG_MODIFIERS) assert.equal(checkCommand('ls${IFS' + mod + '}-la').verdict, 'allow', mod);
});

test('foldIfs reads each form', () => {
  assert.equal(foldIfs('a${IFS}b$IFS/c${IFS:0:1}d${IFS%' + 'z'.repeat(50) + '}e'), 'a b /c d e');
  assert.equal(foldIfs('$IFSx ${IFSX} ${IFS'), '$IFSx ${IFSX} ${IFS');
  assert.equal(foldIfs('${IFS:a\n}b'), '${IFS:a\n}b');
});

test('many unclosed ${IFS: on one line stay fast', () => {
  const t0 = process.hrtime.bigint();
  foldIfs('x${IFS:'.repeat(60000) + '\n}');
  foldIfs('${IFS:a}'.repeat(60000));
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e9 < 2);
});
