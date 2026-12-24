'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bashDenial } = require('../lib/hooks/policy');

const HOME = '/home/example';
const deny = (cmd) => bashDenial(cmd, { home: HOME, cwd: HOME + '/app', env: { HOME } });

test('a redirect to a name made of thousands of substitutions is answered in time', () => {
  for (const [name, target] of Object.entries({ backticks: '`'.repeat(100000), 'empty $()': '$()'.repeat(33000), 'the same command': '$(a)'.repeat(25000), 'text between': 'x$(a)'.repeat(20000), 'different commands': Array.from({ length: 12000 }, (_, i) => '`' + i + '`').join('') })) {
    for (const cmd of ['echo a > f' + target, 'echo a >' + target, 'echo a > "f' + target + '"']) {
      const from = process.hrtime.bigint();
      deny(cmd);
      const ms = Number(process.hrtime.bigint() - from) / 1e6;
      assert.ok(ms < 5000, name + ': ' + Math.round(ms) + ' ms');
    }
  }
});

test('a device named by a substitution in a redirect target is still found', () => {
  for (const cmd of ['echo a > $(echo /dev/sda)', 'echo a > /dev/$(echo sda)', 'echo a > `echo /dev/`sda', 'echo a > $(true)/dev/$(echo sda)$(true)', 'echo a > ``/dev/`echo sda`']) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ['echo a > out-$(date +%F).txt', 'echo a > `git rev-parse HEAD`.log', 'echo a > $(echo a)$(echo b)']) assert.equal(deny(cmd), null, cmd);
});
