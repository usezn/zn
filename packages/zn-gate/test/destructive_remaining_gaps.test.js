'use strict';

process.env.ZN_STATS = 'off';

// More ways to write a destructive command: a fork bomb held in a variable, in base64 that is decoded and run, in an alias, or started by a parallel
// xargs; xargs with its input on the line; text piped or here-string'ed into a shell; ssh (the remote command is read like a local one); alias and
// hash -p names; a value made by echo or printf; and a blank inside ${...}. The rows are in test/fixtures/destructive_remaining_gaps.json and the wide
// list in the shared corpus (test/fixtures/destructive_commands.json); the Python tests read the same files. Only text is checked: nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLinear } = require('./helpers/time_ratio');
const { checkCommand } = require('../lib/destructive');
const fixture = require('./fixtures/destructive_remaining_gaps.json');

const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

test('the rows of the fixture name the expected rule', () => {
  assert.ok(fixture.rows.length > 70);
  for (const [cmd, want] of fixture.rows) assert.equal(rule(cmd), want, cmd);
});

test('a nested ssh counts toward the nesting limit', () => {
  const deep = (n) => 'ssh h '.repeat(n) + '"' + fixture.danger + '"';
  assert.equal(rule(deep(1)), 'rm_root_home');
  assert.equal(rule(deep(2)), 'rm_root_home');
  assert.equal(rule(deep(6)), 'too_many_commands');
});

test('more than 64 uses of one alias are refused, not skipped', () => {
  const many = (n) => "alias a='ls'; " + 'a; '.repeat(n);
  assert.equal(rule(many(10)), 'allow');
  assert.equal(rule(many(100)), 'too_many_commands');
});

test('the new readings stay linear on 200 KB inputs', () => {
  for (const u of ['echo ZWNobyBoZWxsbw== | base64 -d | sh; ', "ssh host 'ls'; ", 'echo a | xargs echo; ', 'echo a | xargs -P4 -n1 echo; ', 'x=${a b}; ', 'X=$(echo hi); ',
    'echo hi | sh; ', 'hash -p /bin/ls l; ', "alias ll='ls'; ", 'xargs -P4 echo <<< "a b"; ', "B=':(){ :|:& };:'; echo \"$B\" | cat; "]) {
    assertLinear(rule, (n) => u.repeat(Math.floor(n / u.length)), 200 * 1024 - 8, JSON.stringify(u));
  }
  assertLinear(rule, (n) => 'echo ' + 'A'.repeat(n) + ' | base64 -d | sh', 200 * 1024 - 40, 'one long base64 text');
  assertLinear(rule, (n) => 'alias a=' + 'x'.repeat(n) + '; a', 200 * 1024 - 40, 'one long alias body');
  assertLinear(rule, (n) => ('echo ' + 'A'.repeat(100) + ' | base64 -d | sh; ').repeat(Math.floor(n / 130)), 200 * 1024 - 200, 'many base64 texts');
  assertLinear(rule, (n) => 'xargs ' + '-n1 '.repeat(n) + 'echo', 60000, 'many xargs options');
  assertLinear(rule, (n) => 'ssh ' + '-o x '.repeat(n) + 'host ls', 60000, 'many ssh options');
});
