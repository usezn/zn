'use strict';
// Shared key folders and a linked pack folder (the Python package has the same tests).
// - loadTrustedKeyMap refuses a key folder, a zn folder or a public key file that another account owns or can write to.
// - writeEvidencePack refuses a link at --out before it changes the mode of anything.
// Temporary folders and invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ck = require('../lib/evidence_checkpoints');
const evidence = require('../lib/evidence');

const POSIX = process.platform !== 'win32' && typeof process.geteuid === 'function';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-folder-hardening-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function keyDir(t, mode = 0o700) {
  const dir = tempDir(t);
  const zn = path.join(dir, 'zn');
  fs.mkdirSync(zn);
  fs.chmodSync(zn, 0o700);
  const keys = path.join(zn, 'keys');
  fs.mkdirSync(keys);
  fs.chmodSync(keys, mode);
  return { dir, zn, keys };
}

test('loadTrustedKeyMap: a private key folder is accepted', { skip: !POSIX && 'POSIX only: checks owner, mode bits and links of key folders' }, (t) => {
  const { zn, keys } = keyDir(t);
  assert.equal(ck.loadTrustedKeyMap(keys, zn).size, 0);
});

for (const mode of [0o720, 0o702, 0o777]) {
  test(`loadTrustedKeyMap: a key folder with mode ${mode.toString(8)} is refused`, { skip: !POSIX && 'POSIX only: checks owner, mode bits and links of key folders' }, (t) => {
    const { keys } = keyDir(t, mode);
    assert.throws(() => ck.loadTrustedKeyMap(keys), (e) =>
      /other users can write to it/.test(e.message) && e.message.includes(`chmod go-w ${keys}`));
  });
}

test('loadTrustedKeyMap: readable by others but not writable is accepted', { skip: !POSIX && 'POSIX only: checks owner, mode bits and links of key folders' }, (t) => {
  const { zn, keys } = keyDir(t, 0o755);
  assert.equal(ck.loadTrustedKeyMap(keys, zn).size, 0);
});

test('loadTrustedKeyMap: a writable zn folder is refused when its default keys are used', { skip: !POSIX && 'POSIX only: checks owner, mode bits and links of key folders' }, (t) => {
  const { zn, keys } = keyDir(t);
  fs.chmodSync(zn, 0o777);
  assert.throws(() => ck.loadTrustedKeyMap(keys, zn), /other users can write/);
  // A key folder named on the command line does not depend on its parent.
  assert.equal(ck.loadTrustedKeyMap(keys).size, 0);
});

test('loadTrustedKeyMap: a linked zn folder is refused', { skip: !POSIX && 'POSIX only: checks owner, mode bits and links of key folders' }, (t) => {
  const { dir, zn, keys } = keyDir(t);
  const link = path.join(dir, 'zn-link');
  fs.symlinkSync(zn, link);
  assert.throws(() => ck.loadTrustedKeyMap(keys, link), /symlink zn folder/);
});

test('loadTrustedKeyMap: a key folder owned by another user is refused', { skip: !POSIX && 'POSIX only: checks owner, mode bits and links of key folders' }, (t) => {
  const { keys } = keyDir(t);
  const real = process.geteuid;
  const uid = real();
  process.geteuid = () => uid + 1;
  t.after(() => { process.geteuid = real; });
  assert.throws(() => ck.loadTrustedKeyMap(keys), (e) =>
    /belongs to another user/.test(e.message) && /sudo chown -R/.test(e.message));
});

test('loadTrustedKeyMap: writable trusted folders are refused', { skip: !POSIX && 'POSIX only: checks owner, mode bits and links of key folders' }, (t) => {
  const { keys } = keyDir(t);
  const trusted = path.join(keys, 'trusted');
  fs.mkdirSync(trusted);
  fs.chmodSync(trusted, 0o770);
  assert.throws(() => ck.loadTrustedKeyMap(keys), /other users can write/);
  fs.chmodSync(trusted, 0o700);
  const sub = path.join(trusted, 'abc');
  fs.mkdirSync(sub);
  fs.chmodSync(sub, 0o777);
  assert.throws(() => ck.loadTrustedKeyMap(keys), (e) => e.message.includes(`key folder ${sub}`));
});

test('loadTrustedKeyMap: writable public key files are refused before they are read', { skip: !POSIX && 'POSIX only: checks owner, mode bits and links of key folders' }, (t) => {
  const { keys } = keyDir(t);
  for (const name of [ck.KEY_FILES.edPub, ck.KEY_FILES.mldsaPub]) {
    const p = path.join(keys, name);
    fs.writeFileSync(p, 'not a key');
    fs.chmodSync(p, 0o666);
  }
  assert.throws(() => ck.loadTrustedKeyMap(keys), (e) =>
    /Refused key file/.test(e.message) && /chmod go-w/.test(e.message));
});

test('loadTrustedKeyMap: the fix command quotes the path', { skip: !POSIX && 'POSIX only: checks owner, mode bits and links of key folders' }, (t) => {
  const dir = tempDir(t);
  const keys = path.join(dir, "my keys's");
  fs.mkdirSync(keys);
  fs.chmodSync(keys, 0o777);
  assert.throws(() => ck.loadTrustedKeyMap(keys), (e) => e.message.includes("chmod go-w '"));
});

// ---------- pack --out link ----------

function smallLog(t) {
  const dir = tempDir(t);
  const log = path.join(dir, 'evidence.jsonl');
  evidence.logEvidence({ agent: 'test', action: 'tool_call', verdict: 'allow', payload: 'x' }, log);
  return { dir, log };
}

test('writeEvidencePack: a link at --out is refused before any chmod', (t) => {
  const { dir, log } = smallLog(t);
  const target = path.join(dir, 'somewhere');
  fs.mkdirSync(target);
  if (POSIX) fs.chmodSync(target, 0o755);
  const link = path.join(dir, 'out-link');
  try {
    fs.symlinkSync(target, link, 'dir');
  } catch {
    t.skip('symlinks not available');
    return;
  }
  assert.throws(() => evidence.writeEvidencePack(link, { generator: 'test' }, log), /is a link or not a folder/);
  assert.deepEqual(fs.readdirSync(target), []);
  if (POSIX) assert.equal(fs.statSync(target).mode & 0o777, 0o755);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
});

test('writeEvidencePack: a file at --out is refused and kept', (t) => {
  const { dir, log } = smallLog(t);
  const f = path.join(dir, 'a-file');
  fs.writeFileSync(f, 'keep');
  assert.throws(() => evidence.writeEvidencePack(f, { generator: 'test' }, log), /is a link or not a folder/);
  assert.equal(fs.readFileSync(f, 'utf8'), 'keep');
});
