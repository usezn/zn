'use strict';
// A protected file read through a parameter expansion with a default value, another user's home (~name), a /proc link to the
// working folder or the root, or an alias that changes folder is refused like the plain path. Look-alikes that reach nothing
// protected stay allowed. The fixtures are a scratch home and inert text; nothing is executed.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const policy = require('../lib/hooks/policy');
const { tempDir } = require('./helpers/tmp');

function setup(t) {
  const home = tempDir(t, 'zn-expansions-');
  fs.mkdirSync(path.join(home, '.aws'), { recursive: true });
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  fs.mkdirSync(path.join(home, 'proj'), { recursive: true });
  return { home, proj: path.join(home, 'proj'), aws: path.join(home, '.aws') };
}

test('a default-value expansion of HOME is the home folder and the default, whatever the hook sees', (t) => {
  const { home, proj } = setup(t);
  for (const env of [{}, { HOME: home }]) {
    const opts = { home, cwd: proj, env };
    for (const cmd of ['cat ${HOME:-/root}/.zn/vault.age', 'cat ${HOME:=/root}/.aws/credentials', 'cat ${HOME:+/root}/.aws/credentials',
      'cat ${HOME-/root}/.aws/credentials', 'cat "${HOME:-/root}/.aws/credentials"', 'cat ${HOME:?}/.aws/credentials',
      'cat ${HOME%/}/.zn/vault.age', 'cat ${HOME:0}/.aws/credentials', 'cat ${HOME/x/y}/.ssh/id_rsa',
      'cat ${UNSET:-$HOME}/.zn/vault.age', 'cat ${X:-${HOME}}/.zn/vault.age', 'cat ${HOME:-~}/.zn/vault.age',
      'cat ${UNSET:-/root/.aws/credentials}', 'cat ${HOME}/.aws/credentials', 'cat $HOME/.aws/credentials',
      'cat ${USERPROFILE:-/root}/.aws/credentials']) {
      assert.ok(policy.bashDenial(cmd, opts), cmd);
    }
  }
});

test('expansions that reach nothing protected stay allowed', (t) => {
  const { home, proj } = setup(t);
  const opts = { home, cwd: proj, env: {} };
  for (const cmd of ['cat ${HOME:-/root}/notes.txt', 'cat ${HOME}/notes.txt', 'cat ${HOME%/}/readme.md', 'cat ${NAME:-default}/readme.md',
    'cat ${HOME:-/root}/.aws/credentials.example', 'echo ${HOME:-/root}', 'ls ${HOME:-/root}/projects', 'cat ${X:-a}/${Y:-b}.txt']) {
    assert.equal(policy.bashDenial(cmd, opts), null, cmd);
  }
});

test('another account\'s home (~root, ~user) is read as the user\'s own', (t) => {
  const { home, proj } = setup(t);
  const opts = { home, cwd: proj, env: { HOME: home } };
  for (const cmd of ['cat ~root/.zn/vault.age', 'cat ~nobody/.zn/vault.age', 'cat ~root/.aws/credentials', 'cat ~ubuntu/.ssh/id_rsa',
    'cat ~root/.docker/config.json', 'cat ~svc.user/.zn/vault.age']) {
    assert.ok(policy.bashDenial(cmd, opts), cmd);
  }
  for (const cmd of ['cat ~root/notes.txt', 'cat ~nobody/readme.md', 'ls ~root', 'cat ~/notes.txt', 'echo ~root']) {
    assert.equal(policy.bashDenial(cmd, opts), null, cmd);
  }
});

test('/proc/self/cwd is the working folder and /proc/<pid>/root is the root', (t) => {
  const { home, proj, aws } = setup(t);
  const inAws = { home, cwd: aws, env: { HOME: home } };
  for (const cmd of ['cat /proc/self/cwd/credentials', 'cat /proc/thread-self/cwd/credentials', 'cat /proc/1234/cwd/credentials',
    'cat /proc/self/cwd/./credentials', 'cat /proc/self/cwd/x/../credentials']) {
    assert.ok(policy.bashDenial(cmd, inAws), cmd);
  }
  const opts = { home, cwd: proj, env: { HOME: home } };
  for (const cmd of ['cat /proc/self/cwd/../.aws/credentials', 'cat /proc/self/root' + home + '/.aws/credentials',
    'cat /proc/1/root' + home + '/.zn/vault.age', 'cat /proc/self/root/etc/../' + home.slice(1) + '/.ssh/id_rsa',
    'cd ~/.aws && cat /proc/self/cwd/credentials', 'cd ~/.aws && cat /proc/self/cwd/./credentials']) {
    assert.ok(policy.bashDenial(cmd, opts), cmd);
  }
  for (const cmd of ['cat /proc/self/cwd/notes.txt', 'cat /proc/self/status', 'cat /proc/self/cmdline', 'cat /proc/1234/root/etc/hostname',
    'ls /proc/self/cwd', 'cat /proc/self/cwd/credentials.txt', 'cd src && cat /proc/self/cwd/config.json']) {
    assert.equal(policy.bashDenial(cmd, opts), null, cmd);
  }
});

test('an alias or function defined in the command that changes folder or reads a protected file is followed', (t) => {
  const { home, proj } = setup(t);
  const opts = { home, cwd: proj, env: { HOME: home } };
  for (const cmd of ['alias w="cd ~/.aws"; w; cat credentials', 'alias w="cd ~/.aws" && w && cat credentials',
    'alias w="pushd ~/.aws"; w; cat credentials', 'f() { cd ~/.aws; }; f; cat credentials',
    'alias w="cat ~/.aws/credentials"; w', 'w() { cat ${HOME:-/root}/.zn/vault.age; }; w', 'alias w="cat ~root/.zn/vault.age"; w',
    'alias w=\'cat ${HOME:-/root}/.aws/credentials\'; w', 'function w { cat /proc/self/root' + home + '/.zn/vault.age; }; w']) {
    assert.ok(policy.bashDenial(cmd, opts), cmd);
  }
  for (const cmd of ['alias ll="ls -la"; ll', 'alias w="cd src"; w; cat credentials', 'alias w="cd ~/.aws"; w; ls',
    'w() { ls ~/.aws; }; w', 'alias w="echo hi"; w', 'f() { cat ${HOME:-/root}/notes.txt; }; f']) {
    assert.equal(policy.bashDenial(cmd, opts), null, cmd);
  }
});
