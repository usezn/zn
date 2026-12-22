'use strict';

process.env.ZN_STATS = 'off';

// A block device is found whatever the spelling of its path: repeated slashes, "." and ".." segments.
// Example device names only. Nothing is run: only the text is checked.

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand } = require('../lib/destructive');

const verdict = (cmd) => checkCommand(cmd).verdict;

const SPELLINGS = ['/dev/./sda', '//dev/sda', '/dev//sda', '/dev/../dev/sda', '/dev/./././sda', '///dev///sda', '/./dev/sda', '/dev/null/../sda', '/../dev/sda'];
const FORMS = [
  (d) => `dd if=/dev/zero of=${d}`,
  (d) => `echo x > ${d}`,
  (d) => `echo x >> ${d}`,
  (d) => `mkfs.ext4 ${d}`,
  (d) => `wipefs -a ${d}`,
  (d) => `shred -n1 ${d}`,
];
const ALLOW = ['/dev/null', '/dev/stdout', '/dev/./null', '//dev/null', '/dev/../dev/stdout', '/dev/fd/1', '/dev/./zero'];

test('block device spellings are refused in every form', () => {
  for (const d of SPELLINGS) for (const f of FORMS) assert.equal(verdict(f(d)), 'block', f(d));
});

test('plain device is refused as before', () => {
  for (const f of FORMS) assert.equal(verdict(f('/dev/sda')), 'block', f('/dev/sda'));
});

test('non-device targets stay allowed under the same spellings', () => {
  for (const d of ALLOW) for (const f of [(x) => `echo x > ${x}`, (x) => `dd if=/dev/zero of=${x} count=1`]) {
    assert.notEqual(verdict(f(d)), 'block', f(d));
  }
});
