'use strict';

process.env.ZN_STATS = 'off';

// Deny branches of the destructive-command check that no other test reaches: a shell string nested deeper than the
// check follows (the env -S and the flock/runuser string forms), the same refusal when every rule is off, and an sgdisk
// backup option with no file after it. Commands are classified only; nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');

const destructive = require('../lib/destructive');

const { checkCommand, denial, DEFAULT_RULES } = destructive;

// The command wrapped in `env -S '...'` that many times (single quotes inside are closed and reopened).
const envS = (s) => "env -S '" + s.replace(/'/g, "'\\''") + "'";
// The command wrapped in `flock LOCK -c "..."` and `runuser -u nobody -c "..."`, with the shell-special characters escaped.
const shQuoted = (s) => s.replace(/(["\\$`])/g, '\\$1');
const flockC = (s) => 'flock /var/lock/zn-example -c "' + shQuoted(s) + '"';
const runuserC = (s) => 'runuser -u nobody -c "' + shQuoted(s) + '"';

const wrap = (layer, cmd, levels) => {
  let s = cmd;
  for (let k = 0; k < levels; k++) s = layer(s);
  return s;
};

test('an env -S string nested four levels deep is refused as too many commands', () => {
  const cmd = wrap(envS, 'rm -rf /home/example', 4);
  const r = checkCommand(cmd);
  assert.equal(r.verdict, 'block');
  assert.equal(r.rule, 'destructive:too_many_commands');
  assert.match(r.reason, /it has more commands than can be checked, so it is refused rather than guessed at/);
});

test('a flock or runuser string nested four levels deep is refused as too many commands', () => {
  for (const layer of [flockC, runuserC]) {
    const cmd = wrap(layer, 'ls -la', 4);
    assert.equal(checkCommand(cmd).rule, 'destructive:too_many_commands', cmd);
  }
});

test('the depth limit is three: a deeper string is refused even when its command is harmless', () => {
  assert.equal(checkCommand(wrap(envS, 'ls -la', 3)).verdict, 'allow');
  assert.equal(checkCommand(wrap(envS, 'ls -la', 4)).rule, 'destructive:too_many_commands');
  assert.equal(checkCommand(wrap(flockC, 'ls -la', 4)).rule, 'destructive:too_many_commands');
});

test('the deny message of the hook names the too-many-commands rule for the default rules', () => {
  const msg = denial(wrap(envS, 'rm -rf /home/example', 4), DEFAULT_RULES);
  assert.match(msg, /^zn blocked this: it has more commands than can be checked/);
  assert.match(msg, /\(rule: destructive:too_many_commands\)/);
});

test('with every destructive rule switched off, a too-deep string is not refused', () => {
  // An empty rule list turns the check off, so the depth refusal (like every other rule) does not apply.
  assert.equal(denial(wrap(envS, 'rm -rf /home/example', 4), []), null);
  assert.equal(denial(wrap(flockC, 'ls -la', 4), []), null);
});

test('sgdisk with a backup option and no file after it is refused as a disk write', () => {
  const r = checkCommand('sgdisk -b');
  assert.equal(r.verdict, 'block');
  assert.equal(r.rule, 'destructive:disk_overwrite');
});
