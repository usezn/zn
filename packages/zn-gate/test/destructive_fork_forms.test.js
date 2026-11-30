'use strict';

process.env.ZN_STATS = 'off';

// The fork_bomb rule beyond the classic one-function form: the function keyword, functions that call each other, endless loops
// that start background jobs, and loops that fork in perl, python, ruby and node. The wide list is in the shared corpus
// (test/fixtures/destructive_commands.json, read by the Python tests too). Only text is checked: nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLinear } = require('./helpers/time_ratio');
const { checkCommand } = require('../lib/destructive');

const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

test('fork bomb spellings: each one under fork_bomb, and the harmless look-alikes allowed', () => {
  const bombs = [
    'function f { f | f & }; f', 'a(){ b|b& };b(){ a|a& };a', 'f(){ f& f& };f', 'f(){ f|f; };f', ':(){ :|:\\\n& };:', 'f(){${IFS}f|f&${IFS}};f',
    'while true; do bash & done', 'while :; do $0 & done', 'until false; do sh & done', 'for ((;;)); do bash & done',
    "perl -e 'fork while 1'", 'python3 -c "import os\nwhile 1: os.fork()"', "ruby -e 'loop { fork }'",
  ];
  for (const c of bombs) assert.equal(rule(c), 'fork_bomb', JSON.stringify(c));
  const fine = [
    'f(){ echo hi; }; f', 'f(){ ls | wc -l; }; f', 'while true; do ./server & sleep 5; done', 'while read l; do process "$l" & done < list.txt',
    'f(){ if [ $1 -gt 0 ]; then f $(($1-1)) | cat; fi; }; f 3', "perl -e 'print 1'", 'f(){ f|f& }',
  ];
  for (const c of fine) assert.equal(rule(c), 'allow', JSON.stringify(c));
});

test('the fork bomb readings stay linear on 200 KB inputs', () => {
  for (const u of ['f(){ ls | wc; }; f; ', 'while true; do echo a; sleep 1; done; ']) {
    assertLinear(rule, (n) => u.repeat(Math.floor(n / u.length)), 200 * 1024 - 8, JSON.stringify(u));
  }
  assertLinear(rule, (n) => Array.from({ length: n }, (_, i) => `f${i}(){ g${i}|g${i}; };`).join('') + 'f1', 6000, 'many function definitions');
  assertLinear(rule, (n) => 'f(){ ' + 'x '.repeat(n) + '}; f', 90000, 'one long function body');
});
