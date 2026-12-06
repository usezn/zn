'use strict';

process.env.ZN_STATS = 'off';

// A > glued to a word starts a redirect of its own, except inside `...` and ${...} (it belongs to the inner command or
// to the expansion), and no text of a split word is lost. The Python port has the same table
// (tests/test_destructive_glued_redirect_nesting.py): both must give the same verdicts. Only example paths.

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand } = require('../lib/destructive');

const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

const CASES = [
  // A plain glued redirect onto a block device is still refused.
  ['echo x>/dev/sda', 'disk_overwrite'],
  ['echo >/dev/sda', 'disk_overwrite'],
  ['echo 2>/dev/sda', 'disk_overwrite'],
  // The > comes after a closed `...` or ${...}: it is a redirect of the outer command.
  ['echo `echo a`>/dev/sda', 'disk_overwrite'],
  ['echo ${a}>/dev/sda', 'disk_overwrite'],
  ['echo ${a>b}>/dev/sda', 'disk_overwrite'],
  ['cat ${f>g} x>/dev/sda', 'disk_overwrite'],
  ['echo "$(cat a>/dev/sda)"', 'disk_overwrite'],
  ['echo `echo x>/dev/sda`', 'disk_overwrite'],
  // The > is inside ${...} (an expansion, not a redirect) or in text that is not a block device.
  ['echo ${a>/dev/sda}', 'allow'],
  ['echo x${HOME:-a>/dev/sda}', 'allow'],
  ['echo `cat a>b` ok', 'allow'],
  ['echo x`echo />x`', 'allow'],
  // Quotes and backslashes: the > is text.
  ['echo "x>/dev/sda"', 'allow'],
  ['echo x\\>/dev/sda', 'allow'],
  // No text is dropped: an escaped last character stays in the word, so /dev/sd\a is /dev/sda and a\; is not.
  ['echo x>/dev/sd\\a', 'disk_overwrite'],
  ['echo a>/dev/sda\\;', 'allow'],
  ['echo a>b\\;', 'allow'],
  // A target made by a substitution is not known: allowed here (the substitution is checked on its own).
  ['cat /tmp/example>`echo /dev/sda`', 'allow'],
];

for (const [cmd, want] of CASES) {
  test(`glued redirect inside or outside a substitution: ${cmd}`, () => assert.equal(rule(cmd), want, cmd));
}
