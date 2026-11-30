'use strict';
const test = require('node:test');
const assert = require('node:assert');
const policy = require('../lib/hooks/policy');

test('instruction write notice: a long file name is cut with three dots, in plain ASCII', () => {
  const long = '/home/user/' + 'a'.repeat(120) + '/CLAUDE.md';
  const n = policy.instructionWriteNotice(long, { home: '/home/user', cwd: '/home/user', env: {} });
  assert.ok(n, 'the file is an instruction file');
  assert.ok(n.file.endsWith('...'), n.file);
  assert.equal(n.file.length, 80);
  assert.doesNotMatch(n.ask + n.deny, /[^\x20-\x7e]/);
});
