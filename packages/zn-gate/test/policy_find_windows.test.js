'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every command is a string handed to the policy; none of them is run. The policy is loaded with the Windows path
// rules, so the checks of `find` read a drive letter and its root folder on any host.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'lib', 'hooks', 'policy.js');
function loadWin32() {
  delete require.cache[require.resolve(FILE)];
  const realLoad = Module._load;
  Module._load = function (request) { return request === 'path' ? path.win32 : realLoad.apply(this, arguments); };
  try { return require(FILE); } finally { Module._load = realLoad; }
}
const policy = loadWin32();

const HOME = 'C:\\Users\\x';
function deny(cmd, extra) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return policy.bashDenial(cmd, { home: HOME, cwd: HOME + '\\proj', env: { HOME }, ...extra }); } finally { Object.defineProperty(process, 'platform', real); }
}
const refused = (cmd, extra) => assert.match(String(deny(cmd, extra)), /zn's own folder/, cmd);
const allowed = (cmd, extra) => assert.equal(deny(cmd, extra), null, cmd);

test('a find from the root of the drive, written in any way, reaches the home folder', () => {
  for (const root of ['/', 'C:/', 'c:/', "'C:\\'", '/c', '/c/', '/C/', '/cygdrive/c', '/mnt/c', '//c/', '../../..', 'C:/Users/..', '/*', 'C:/*', '~/../..']) {
    // Deleting from a drive root is refused by the rule on destructive commands first.
    for (const act of ['-type f -delete', '-name secrets.age -exec rm {} +']) assert.notEqual(deny(`find ${root} ${act}`), null, root);
    refused(`find ${root} -type f -exec gzip {} +`);
    refused(`find ${root} -name secrets.age -exec cat {} +`);
  }
  assert.notEqual(deny('find C:/ -execdir rm -rf Users/x/.zn \\;'), null);
  refused('cd / && find . -type f -exec gzip {} +');
  refused('cd C:/ && find . -type f -exec gzip {} +');
  refused('find . -type f -exec gzip {} +', { cwd: 'C:\\' });
  refused('find -L /proc/self/root -name secrets.age -delete');
});

test('a find from the home folder, or a folder above it, is read with a drive letter', () => {
  for (const root of ['~', '$HOME', 'C:/Users', 'C:/Users/x', 'C:/USERS/X', '/c/Users/x', '/cygdrive/c/Users', '/mnt/c/Users/x', '..', 'C:/Users/*', '/c/U*/x']) {
    refused(`find ${root} -name '*.age' -delete`);
    refused(`find ${root} -type f -exec gzip {} +`);
  }
});

test('a find in a project or on another drive stays allowed', () => {
  for (const cmd of ["find . -name '*.pyc' -delete", 'find . -type f -delete', 'find C:/Users/x/proj -type f -delete', 'find /c/Users/x/proj -type f -exec gzip {} +', 'find D:/ -type f -exec gzip {} +',
    'find /d/ -type f -exec gzip {} +', 'find D:/build -type f -delete', 'find C:/ -type f -size +1G', "find / -name '*.log' | head", 'find C:/Users/other/tmp -type f -delete']) allowed(cmd);
});

test('zn files on another drive are found from its root', () => {
  for (const root of ['D:/', '/d', 'D:/state']) refused(`find ${root} -type f -exec gzip {} +`, { env: { HOME, ZN_HOME: 'D:\\state\\zn' } });
  allowed('find D:/other -type f -delete', { env: { HOME, ZN_HOME: 'D:\\state\\zn' } });
});
