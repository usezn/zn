'use strict';

// Auto-allow (lib/hooks/auto-allow.js): a dangling symbolic link and a file with more than one hard link get no auto-allow.
// Static checks on a fictitious project; nothing runs.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const autoAllow = require('../lib/hooks/auto-allow');
const { tempDir } = require('./helpers/tmp');

const BIN = fs.existsSync('/usr/bin/ls') ? '/usr/bin/' : '/bin/';
const HAVE_BIN = fs.existsSync(BIN + 'ls');
// Per program: on macOS ls and cat are in /bin, but head, tail, diff, wc and stat only in /usr/bin.
const binOf = (name) => [BIN, '/usr/bin/', '/bin/'].find((d) => fs.existsSync(d + name)) || BIN;
const withBin = (c) => c.replace(/^(ls|pwd|cat|head|tail|wc|stat|diff|grep|egrep|fgrep|echo)(?=[ \t]|$)/, (p) => binOf(p) + p);
const skip = HAVE_BIN ? false : 'no /bin or /usr/bin programs on this system';

test('a dangling symbolic link, as the file or as a folder on the way to it, gets no auto-allow; a missing file is still fine', { skip }, (t) => {
  const cwd = tempDir(t, 'zn-links-');
  try {
    fs.symlinkSync('not-there.js', path.join(cwd, 'dangling.js'));
    fs.symlinkSync('no-such-dir', path.join(cwd, 'dangdir'));
    fs.symlinkSync('a.js', path.join(cwd, 'ok.js'));
  } catch (e) { t.skip('symlinks are not available: ' + e.code); return; }
  fs.writeFileSync(path.join(cwd, 'a.js'), 'x\n');
  for (const c of ['cat dangling.js', 'head dangling.js', 'grep x dangling.js', 'diff a.js dangling.js', 'stat dangling.js', 'wc -l dangling.js', 'cat dangdir/x.js', 'ls dangling.js']) {
    assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), false, c);
  }
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat missing.js'), cwd), true);
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat ok.js'), cwd), true);
});

test('a file with more than one hard link gets no auto-allow', { skip }, (t) => {
  const cwd = tempDir(t, 'zn-links-');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'x\n');
  fs.writeFileSync(path.join(cwd, 'b.js'), 'x\n');
  try { fs.linkSync(path.join(cwd, 'a.js'), path.join(cwd, 'a-copy.js')); } catch (e) { t.skip('hard links are not available: ' + e.code); return; }
  for (const c of ['cat a.js', 'cat a-copy.js', 'head a.js', 'grep x a-copy.js', 'diff a.js b.js', 'wc -l a.js', 'stat a.js']) {
    assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), false, c);
  }
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat b.js'), cwd), true);
  // Once the second name is gone the file is an ordinary one again.
  fs.unlinkSync(path.join(cwd, 'a-copy.js'));
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat a.js'), cwd), true);
});

test('a folder has several links by nature and stays allowed for ls', { skip }, (t) => {
  const cwd = tempDir(t, 'zn-links-');
  fs.mkdirSync(path.join(cwd, 'src', 'deep'), { recursive: true });
  assert.equal(autoAllow.isReadOnlyCommand(withBin('ls src'), cwd), true);
});

test('a program that reads files gets no auto-allow for a folder or a named pipe; ls still lists them', { skip }, (t) => {
  const cwd = tempDir(t, 'zn-links-');
  fs.mkdirSync(path.join(cwd, 'src'));
  fs.writeFileSync(path.join(cwd, 'a.js'), 'x\n');
  for (const c of ['cat src', 'head src', 'diff . src', 'wc -l src']) {
    assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), false, c);
  }
  assert.equal(autoAllow.isReadOnlyCommand(withBin('ls src'), cwd), true);
  if (process.platform === 'win32') return;
  try { require('child_process').execFileSync('mkfifo', [path.join(cwd, 'pipe.js')]); } catch (e) { t.skip('mkfifo is not available: ' + e.code); return; }
  for (const c of ['cat pipe.js', 'head pipe.js', 'grep x pipe.js', 'diff a.js pipe.js']) {
    assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), false, c);
  }
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat a.js'), cwd), true);
});
