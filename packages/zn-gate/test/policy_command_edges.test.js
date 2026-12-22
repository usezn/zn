'use strict';

process.env.ZN_STATS = 'off';

// Decisions of the command policy that no other test held in place. Static checks only: every command is a string handed
// to the policy; none of them is run and no file is read.

const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../lib/hooks/policy');

const HOME = '/home/example';
const deny = (cmd) => policy.bashDenial(cmd, { home: HOME, cwd: HOME + '/app', env: { HOME } });
const refused = (cmd, why) => assert.match(String(deny(cmd)), why, cmd);
const allowed = (cmd) => assert.equal(deny(cmd), null, cmd);

test('a here-document with an empty end mark does not hide the .env name in it', () => {
  for (const cmd of ['cat <<\n.env\nEOF', "cat <<''\n.env\n", 'cat <<""\n$(cat .env)\n\n']) refused(cmd, /\.env/);
});

test('git grep reading its patterns from .env is refused', () => {
  refused('git grep -f.env x', /\.env/);
});

test('a git option with .env glued to it is not taken for a file git reads', () => {
  allowed('git log -S.env');
  allowed('git diff --no-index a -o./.env');
});

test('dotenvx get gets the message about the values it prints', () => {
  refused('dotenvx get -f .env', /dotenvx get prints the values/);
});

test('one letter next to a variable and a wildcard is not enough to refuse a command', () => {
  allowed('cat ${X}n*');
});

test('a substitution zn cannot read to the end, or that runs eval, is refused as a file name', () => {
  for (const cmd of ['cat $(echo .env\\)', 'cat a$(eval x)', 'cat $(/bin/eval x)', 'cat $(echo a | eval x)', 'cat `eval x`']) refused(cmd, /substitution/);
  allowed('cat $(echo a)');
});
