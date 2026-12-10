'use strict';

process.env.ZN_STATS = 'off';

// Pins the current decision: a loop device (/dev/loopN, /dev/loopNpM, /dev/loop-control) is not a block device for
// disk_overwrite, because it shows a file the user attached, not a disk of the machine. If that decision changes, this
// file and tests/test_destructive_loop_devices.py must change together. Only example paths; nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand } = require('../lib/destructive');

const verdict = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule : 'allow'; };

const LOOP_ALLOWED = [
  'echo x > /dev/loop0',
  'echo x >> /dev/loop0',
  'echo x > "/dev/loop0"',
  'dd if=image.img of=/dev/loop0',
  'dd if=image.img of=/dev/loop0p1',
  'cp image.img /dev/loop0',
  'mkfs.ext4 /dev/loop0',
  'mkswap /dev/loop7',
  'echo x > /dev/loop-control',
  'echo x > /dev/loop*',
];

const REAL_BLOCKED = [
  'echo x > /dev/sda',
  'dd if=image.img of=/dev/sda',
  'cp image.img /dev/sda',
  'mkfs.ext4 /dev/sda1',
  'echo x > /dev/nvme0n1',
  'echo x > /dev/md0',
  'echo x > /dev/dm-0',
];

const PLAIN_FILE_ALLOWED = [
  'echo x > /tmp/example/disk.img',
  'dd if=a.img of=/tmp/example/disk.img',
  'cp image.img /tmp/example/disk.img',
  'mkfs.ext4 /tmp/example/disk.img',
];

test('loop devices are allowed by disk_overwrite (current decision)', () => {
  for (const c of LOOP_ALLOWED) assert.equal(verdict(c), 'allow', c);
});

test('real block devices stay blocked as disk_overwrite', () => {
  for (const c of REAL_BLOCKED) assert.equal(verdict(c), 'destructive:disk_overwrite', c);
});

test('a plain image file is allowed', () => {
  for (const c of PLAIN_FILE_ALLOWED) assert.equal(verdict(c), 'allow', c);
});

test('attaching a loop device to a real disk writes nothing and is allowed (known residual)', () => {
  assert.equal(verdict('losetup /dev/loop0 /dev/sda'), 'allow');
});
