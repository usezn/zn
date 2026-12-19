'use strict';

process.env.ZN_STATS = 'off';

// A redirect whose target is a command substitution is read to its end: nesting of $( ), backticks, quotes and ${ } is
// honoured, the text after the closing parenthesis belongs to the target, and the target counts as every device the
// substitution text can name. The Python port has the same table (tests/test_destructive_substituted_redirect_target.py):
// both must give the same verdicts. Only inert strings and example paths.

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand } = require('../lib/destructive');

const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

const CASES = [
  // The device is named by the substitution, or by the text that follows its closing parenthesis.
  ['echo x > $(echo /dev/sda)', 'disk_overwrite'],
  ['echo x > $(echo /dev)/sda', 'disk_overwrite'],
  ['echo x>$(echo /dev)/sda', 'disk_overwrite'],
  ['echo x >> $(echo /dev/nvme0n1)', 'disk_overwrite'],
  ['echo x 2> $(printf /dev/mmcblk0)', 'disk_overwrite'],
  ['echo x > $(true)/dev/sda', 'disk_overwrite'],
  ['echo x > /dev/s$(echo da)', 'disk_overwrite'],
  ['echo x > "$(echo /dev)/sda"', 'disk_overwrite'],
  ['echo x > "$(echo /dev/sda)"', 'disk_overwrite'],
  // Nesting, quotes and expansions inside the substitution do not end it early.
  ['echo x > $(echo "a)b" /dev/sda)', 'disk_overwrite'],
  ["echo x > $(echo ')' /dev/sda)", 'disk_overwrite'],
  ['echo x > $(echo $(echo /dev)/sda)', 'disk_overwrite'],
  ['echo x > $(echo ${HOME:-a)b} /dev/sda)', 'disk_overwrite'],
  ['echo x > $(echo `echo /dev/sda`)', 'disk_overwrite'],
  ['echo x > $(echo (a) /dev/sda)', 'disk_overwrite'],
  // A backtick target is read to its closing backtick, past ; and |.
  ['echo x > `echo a; echo /dev/sda`', 'disk_overwrite'],
  ['echo x > `echo a | cat /dev/sda`', 'disk_overwrite'],
  // An expansion with a default names a target as well.
  ['echo x > ${V:-/dev/sda}', 'disk_overwrite'],
  // A substitution that is not closed is read to the end of the line.
  ['echo x > $(echo /dev/sda', 'disk_overwrite'],
  ['echo x > `echo /dev/sda', 'disk_overwrite'],
  // Redirects inside substitutions and process substitutions are read too.
  ['echo $(echo x > $(echo /dev/sda))', 'disk_overwrite'],
  ['echo `echo x > $(echo /dev)/sda`', 'disk_overwrite'],
  ['cat <(echo a) > $(echo /dev/sda)', 'disk_overwrite'],
  ['tee >(cat > $(echo /dev/sda))', 'disk_overwrite'],
  // A target that names no device stays allowed.
  ['echo x > $(echo /tmp/example)', 'allow'],
  ['echo x > $(echo /tmp/example)/out.txt', 'allow'],
  ['echo x > $(mktemp)', 'allow'],
  ['echo x > "$(date)".log', 'allow'],
  ['echo x > $(echo "a b")/c', 'allow'],
  ['echo x > $(echo a', 'allow'],
  ['echo x > $VAR/sda', 'allow'],
  // The device is not the target: a descriptor copy, a source, a quoted string, a later command.
  ['echo x 2>&1 $(echo /dev/sda)', 'allow'],
  ['echo $(echo /dev/sda) > /tmp/example.out', 'allow'],
  ["echo '$(echo /dev/sda)' > /tmp/example.out", 'allow'],
  ['echo x > $(echo /tmp/example) ; ls /dev/sda', 'allow'],
  ['echo "x > $(echo /dev/sda)"', 'allow'],
];

for (const [cmd, want] of CASES) {
  test(`redirect target made by a substitution: ${cmd}`, () => assert.equal(rule(cmd), want, cmd));
}

test('long and deeply nested substitution targets are read in bounded time', () => {
  const inputs = [
    'echo x > $(echo a)'.repeat(2000),
    'echo x > $(echo '.repeat(1000),
    'echo x > ' + '$('.repeat(500) + 'echo a' + ')'.repeat(500),
    'echo x > `' + 'echo a; '.repeat(3000) + '`',
  ];
  for (const cmd of inputs) {
    const t0 = Date.now();
    checkCommand(cmd);
    assert.ok(Date.now() - t0 < 5000, `${cmd.slice(0, 40)}: too slow`);
  }
});
