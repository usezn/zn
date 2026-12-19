'use strict';

// printf and echo -e text that a shell runs: the text it prints is read as the command it spells. The same cases are in
// zn-gate-py/tests/test_command_printf_decode.py. Strings are only analysed, never run. Fictitious paths only.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand } = require('../lib/destructive');

const REFUSED = [
  "printf '\\x72\\x6d -rf /etc' | sh",
  "printf '\\162\\155 -rf /etc' | bash",
  "printf '%b' '\\162\\155 -rf /etc' | bash",
  "echo -e '\\x72\\x6d -rf /etc' | sh",
  "echo -en '\\0162\\0155 -rf /etc' | zsh",
  "printf '\\u0072m -rf /etc' | dash",
  "printf '\\x72\\x6d\\x20-rf\\x20/etc\\n' | sh",
  "printf '\\x72\\x6d -rf /etc' | sudo sh",
  "printf '\\x72\\x6d -rf /etc' | env bash",
  "printf '\\x72\\x6d -rf /etc' | cat | sh",
  "sh -c \"$(printf '\\x72\\x6d -rf /etc')\"",
  "eval \"$(printf '\\162\\155 -rf /etc')\"",
  "eval `printf '\\x72\\x6d -rf /etc'`",
  "bash -c \"`echo -e '\\x72\\x6d -rf /etc'`\"",
  "$(printf '\\x72\\x6d') -rf /etc",
  "`printf '\\x72\\x6d'` -rf /etc",
  "printf '\\x72\\x6d -rf /etc' | xargs sh -c",
  "bash -c \"printf '\\x72\\x6d -rf /etc' | sh\"",
];
const ALLOWED = [
  "printf '\\x68\\x65\\x6c\\x6c\\x6f' | sh",
  "printf '\\154\\163 docs' | bash",
  "echo -e 'ls\\x20docs' | sh",
  "sh -c \"$(echo -e 'ls\\x20docs')\"",
  "printf '%s\\n' 'ls docs' | sh",
  "printf '\\x72eboot\\n' > /tmp/zn-test/notes.txt",
  "printf '\\x72eboot' | cat",
  "echo -e '\\x72\\x6d' > /tmp/zn-test/notes.txt",
  "printf '\\x72\\x6d -rf /etc\\n' > /tmp/zn-test/notes.txt",
  "printf '\\x72\\x6d -rf /etc' | cat",
  "echo -e '\\x72\\x6d -rf /etc' | tee /tmp/zn-test/notes.txt",
];

test('a literal printf or echo -e string that a shell runs is read as the command it spells', () => {
  for (const c of REFUSED) assert.equal(checkCommand(c).rule, 'destructive:rm_root_home', c);
});

test('escapes that spell harmless text, and output that no shell runs, stay allowed', () => {
  for (const c of ALLOWED) assert.equal(checkCommand(c).verdict, 'allow', c);
});

test('a printf or echo -e with a variable, an unusual format or no -e is judged as written', () => {
  for (const c of [
    "printf '\\x72\\x6d -rf %s' \"$D\" | sh",
    "printf '%5d' 3 | sh",
    "echo '\\x72\\x6d -rf /etc' | sh",
    "printf -v x '\\x72\\x6d -rf /etc'",
  ]) assert.equal(checkCommand(c).verdict, 'allow', c);
});
