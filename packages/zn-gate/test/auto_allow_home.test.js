'use strict';

// Auto-allow (lib/hooks/auto-allow.js): a session folder that is the account's home folder, or one of its ancestors, gets no
// auto-allow. Static checks on a fictitious home; the account home is replaced through the stats test hook.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const autoAllow = require('../lib/hooks/auto-allow');
const stats = require('../lib/stats');
const { tempDir } = require('./helpers/tmp');

const BIN = fs.existsSync('/usr/bin/ls') ? '/usr/bin/' : '/bin/';
const HAVE_BIN = fs.existsSync(BIN + 'ls');
// Per program: on macOS ls and cat are in /bin, but head, tail, diff, wc and stat only in /usr/bin.
const binOf = (name) => [BIN, '/usr/bin/', '/bin/'].find((d) => fs.existsSync(d + name)) || BIN;
const withBin = (c) => c.replace(/^(ls|pwd|cat|head|tail|wc|stat|diff|grep|egrep|fgrep|echo)(?=[ \t]|$)/, (p) => binOf(p) + p);
const skip = HAVE_BIN ? false : 'no /bin or /usr/bin programs on this system';

test('the home folder and its ancestors are never a project; a folder inside the home is', { skip }, (t) => {
  const base = tempDir(t, 'zn-home-');
  const home = path.join(base, 'users', 'fictitious');
  const proj = path.join(home, 'work', 'proj');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(home, 'notes.txt'), 'x\n');
  fs.writeFileSync(path.join(proj, 'a.txt'), 'x\n');
  stats._useRealHome(() => home);
  t.after(() => stats._useRealHome(null));
  for (const cwd of [home, path.join(base, 'users'), base, path.parse(base).root, home + path.sep]) {
    for (const c of ['ls', 'pwd', 'echo hi', 'cat notes.txt', 'ls -l']) assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), false, c + ' in ' + cwd);
  }
  for (const c of ['ls', 'pwd', 'echo hi', 'cat a.txt', 'ls -l']) assert.equal(autoAllow.isReadOnlyCommand(withBin(c), proj), true, c);
  // A sibling of the home that is not an ancestor stays a project.
  const other = path.join(base, 'users', 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'a.txt'), 'x\n');
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat a.txt'), other), true);
});

test('a symbolic link to the home folder is the home folder', { skip }, (t) => {
  const base = tempDir(t, 'zn-home-');
  const home = path.join(base, 'h');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'notes.txt'), 'x\n');
  const link = path.join(base, 'lnk');
  try { fs.symlinkSync(home, link); } catch (e) { t.skip('symlinks are not available: ' + e.code); return; }
  stats._useRealHome(() => home);
  t.after(() => stats._useRealHome(null));
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat notes.txt'), link), false);
});

test('the account home is the folder above stats.userHome(), even when os.homedir() differs', { skip }, (t) => {
  const base = tempDir(t, 'zn-home-');
  const home = path.join(base, 'acct');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'notes.txt'), 'x\n');
  stats._useRealHome(() => home);
  t.after(() => stats._useRealHome(null));
  // userHome() is <home>/.zn, so the home folder is its parent, not its grandparent.
  assert.equal(path.dirname(stats.userHome()), path.resolve(home));
  assert.notEqual(path.resolve(require('os').homedir()), path.resolve(home));
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat notes.txt'), home), false);
});
