'use strict';
process.env.ZN_STATS = 'off';

// Protected files reached through links in a throwaway home folder (fake contents only): a symbolic link with an innocent
// name, a link to a parent folder, a hard link, and a relative path through a linked folder. Each gets the same decision
// as the protected name, as a tool argument (readDenial, writeDenial) and inside a shell command (bashDenial).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const pol = require('../lib/hooks/policy');
const { tempDir } = require('./helpers/tmp');

const skip = { skip: process.platform === 'win32' ? 'POSIX links; Windows hard links and junctions are not made here' : false };

function layout(t) {
  const root = tempDir(t, 'zn-links-');
  const home = path.join(root, 'home');
  const proj = path.join(home, 'proj');
  for (const d of ['.ssh/keys', '.zn/sub', 'proj']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'FAKE-KEY-NOT-REAL\n');
  fs.writeFileSync(path.join(home, '.zn', 'sub', 'vault.json'), '{"fake":1}\n');
  fs.writeFileSync(path.join(proj, '.env'), 'API_KEY=fake-example-value-123456\n');
  fs.writeFileSync(path.join(proj, 'readme.txt'), 'hello\n');
  const opts = { home, cwd: proj, env: { HOME: home, PATH: process.env.PATH } };
  return { home, proj, opts };
}
const link = (target, file) => fs.symlinkSync(target, file);
const hard = (target, file) => fs.linkSync(target, file);

function blocked(opts, p, mode) {
  const tool = mode === 'w' ? pol.writeDenial(p, opts) : pol.readDenial(p, opts);
  const sh = pol.bashDenial(mode === 'w' ? 'echo x > ' + p : 'cat ' + p, opts);
  return { tool: !!tool, sh: !!sh };
}
function assertBlocked(opts, p, mode) {
  assert.deepEqual(blocked(opts, p, mode), { tool: true, sh: true }, `${mode} ${p}`);
}

test('a symbolic link with an innocent name to a protected file is refused', skip, (t) => {
  const { home, proj, opts } = layout(t);
  link(path.join(home, '.ssh', 'id_ed25519'), path.join(proj, 'notes.txt'));
  link(path.join(proj, '.env'), path.join(proj, 'sample.txt'));
  link(path.join(home, '.zn', 'sub', 'vault.json'), path.join(proj, 'data.txt'));
  assertBlocked(opts, 'notes.txt', 'r');
  assertBlocked(opts, 'sample.txt', 'r');
  assertBlocked(opts, 'data.txt', 'r');
  assertBlocked(opts, 'data.txt', 'w');
});

test('a link to a parent folder of a protected file is refused', skip, (t) => {
  const { home, proj, opts } = layout(t);
  link(path.join(home, '.ssh'), path.join(proj, 'docs'));
  link(path.join(home, '.zn'), path.join(proj, 'cfg'));
  assertBlocked(opts, 'docs/id_ed25519', 'r');
  assertBlocked(opts, 'cfg/sub/vault.json', 'r');
  assertBlocked(opts, 'cfg/sub/vault.json', 'w');
});

test('a hard link to a protected file is refused (device and inode compared)', skip, (t) => {
  const { home, proj, opts } = layout(t);
  hard(path.join(home, '.ssh', 'id_ed25519'), path.join(proj, 'copy.txt'));
  hard(path.join(home, '.zn', 'sub', 'vault.json'), path.join(proj, 'v.txt'));
  hard(path.join(proj, '.env'), path.join(proj, 'cfg.txt'));
  assertBlocked(opts, 'copy.txt', 'r');
  assertBlocked(opts, 'v.txt', 'r');
  assertBlocked(opts, 'v.txt', 'w');
  assertBlocked(opts, 'cfg.txt', 'r');
  // A hard link outside the project and the home folder's own places is found from the file it names.
  const elsewhere = path.join(path.dirname(home), 'elsewhere');
  fs.mkdirSync(elsewhere);
  hard(path.join(home, '.ssh', 'id_ed25519'), path.join(elsewhere, 'k.bin'));
  assertBlocked(opts, path.join(elsewhere, 'k.bin'), 'r');
});

test('a relative path through a linked folder applies ".." to the real place', skip, (t) => {
  const { home, proj, opts } = layout(t);
  link(path.join(home, '.ssh', 'keys'), path.join(proj, 'sl'));
  link(path.join(home, '.zn', 'sub'), path.join(proj, 'zl'));
  assertBlocked(opts, 'sl/../id_ed25519', 'r');
  assertBlocked(opts, 'zl/../sub/vault.json', 'r');
  assertBlocked(opts, 'zl/vault.json', 'w');
});

test('files with other names or other hard links stay allowed', skip, (t) => {
  const { home, proj, opts } = layout(t);
  hard(path.join(proj, 'readme.txt'), path.join(proj, 'readme2.txt'));
  link(path.join(proj, 'readme.txt'), path.join(proj, 'ln.txt'));
  link(path.join(home, '.ssh', 'keys'), path.join(proj, 'sl'));
  for (const p of ['readme.txt', 'readme2.txt', 'ln.txt', 'sl/../readme.txt']) {
    assert.deepEqual(blocked(opts, p, 'r'), { tool: false, sh: false }, p);
  }
  // A public key keeps being readable, linked or not.
  fs.writeFileSync(path.join(home, '.ssh', 'id_ed25519.pub'), 'ssh-ed25519 FAKE\n');
  hard(path.join(home, '.ssh', 'id_ed25519.pub'), path.join(proj, 'pub.txt'));
  assert.equal(pol.readDenial('pub.txt', opts), null);
});
