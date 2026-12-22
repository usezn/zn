'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every command and path is a string handed to the policy; none of them is run or opened.

const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../lib/hooks/policy');

const HOME = '/home/example';
// No HOME in the environment: the spelling itself must lead to the home folder.
const opts = { home: HOME, cwd: HOME + '/app', env: {} };
const WAYS = [(p) => `cat ${p}`, (p) => `cp ${p} /srv/x`, (p) => `rm ${p}`, (p) => `echo x > ${p}`];

test('a home variable of any shell names the home folder', () => {
  for (const home of ['$HOME', '${HOME}', '$env:HOME', '$env:USERPROFILE', '%USERPROFILE%', '%HOMEDRIVE%%HOMEPATH%']) {
    assert.equal(policy.classifyPath(home + '/.zn/config.json', opts)?.kind, 'zn_state', home);
    assert.equal(policy.classifyPath(home + '/.aws/credentials', opts)?.kind, 'credential', home);
    assert.equal(policy.classifyPath(home + '/notes.txt', opts), null, home);
  }
  for (const way of WAYS) assert.match(String(policy.bashDenial(way('${HOME}/.zn/config.json'), opts)), /~\/\.zn/, way('...'));
});

test('~+ is the working folder, also in front of a longer path', () => {
  for (const way of WAYS) assert.match(String(policy.bashDenial(way('~+/../.zn/config.json'), opts)), /~\/\.zn/, way('...'));
  assert.equal(policy.classifyPath('~+/.env', opts)?.kind, 'dotenv');
  assert.equal(policy.bashDenial('cat ~+/src/a.js', opts), null);
});

test('a write below a folder zn cannot place is refused when the rest names a protected folder', () => {
  for (const start of ['~-', '~-0', '~root', '$SOMEWHERE']) {
    assert.match(String(policy.bashDenial(`cp a.txt ${start}/.zn/config.json`, opts)), /~\/\.zn/, start);
    assert.equal(policy.bashDenial(`cp a.txt ${start}/notes/config.json`, opts), null, start);
  }
});

test('a path that is not text is not a protected path, and does not throw', () => {
  for (const p of [null, undefined, '', 7, {}, []]) {
    assert.equal(policy.classifyPath(p, opts), null);
    assert.equal(policy.readDenial(p, opts), null);
    assert.equal(policy.writeDenial(p, opts), null);
  }
});
