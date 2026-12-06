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
  // A target made by a substitution is not known: it is read as the device the substitution text names.
  ['cat /tmp/example>`echo /dev/sda`', 'disk_overwrite'],
  ['cat /tmp/example > `echo /dev/sda`', 'disk_overwrite'],
  ['echo x 2>`echo /dev/nvme0n1`', 'disk_overwrite'],
  ['echo x>>`printf /dev/mmcblk0`', 'disk_overwrite'],
  ['cat /tmp/example>`echo /tmp/example.out`', 'allow'],
  ['cat /tmp/example>`date`', 'allow'],
];

for (const [cmd, want] of CASES) {
  test(`glued redirect inside or outside a substitution: ${cmd}`, () => assert.equal(rule(cmd), want, cmd));
}

// Every word the scanner returns carries start and end offsets into the string it was given (policy.js, scanFirstCommand:
// pushChar sets start and end, the quote branches set them too). splitGlued and rawWord slice the command with them, so a
// word without offsets would silently read as an empty slice.
const { scanFirstCommand } = require('../lib/hooks/policy');

test('scanFirstCommand gives every word integer start and end offsets into its input', () => {
  for (const [cmd] of CASES.concat([['echo "a b" \'c d\' e\ f g>h', ''], ['', '']])) {
    for (const posix of [false, true]) {
      for (const w of scanFirstCommand(cmd, posix).words) {
        assert.ok(Number.isInteger(w.start) && Number.isInteger(w.end), `${cmd}: ${JSON.stringify(w)}`);
        assert.ok(w.start >= 0 && w.end >= w.start && w.end <= cmd.length, `${cmd}: ${JSON.stringify(w)}`);
      }
    }
  }
  const rest = 'echo plain x>/dev/sda';
  const w = scanFirstCommand(rest).words;
  assert.deepEqual(w.map((x) => rest.slice(x.start, x.end)), ['echo', 'plain', 'x>/dev/sda']);
});
