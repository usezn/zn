'use strict';
process.env.ZN_STATS = 'off';
/* Edge cases for runnerSha, launcherDir, writableFix and winProblem in lib/agents/launcher.js.
 * These pin today's behaviour for empty, odd and boundary input. Only fake paths, fake account ids
 * and temporary folders are used. */

const test = require('node:test');
const { WIN_SKIP } = require('./helpers/win_skip');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const launcher = require('../lib/agents/launcher');
const { tempDir } = require('./helpers/tmp');

const { runnerSha, launcherDir, launcherFile, writableFix, winProblem } = launcher;

const ME = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const OTHER = 'S-1-5-21-1111111111-2222222222-3333333333-1002';
const USERS = 'S-1-5-32-545';
const SYSTEM = 'S-1-5-18';
const ADMINS = 'S-1-5-32-544';
const TRUSTED_INSTALLER = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464';
const WRITE_DATA = 0x2;
const APPEND_DATA = 0x4;
const DELETE_CHILD = 0x40;
const DELETE = 0x10000;
const WRITE_DAC = 0x40000;
const WRITE_OWNER = 0x80000;
const GENERIC_ALL = 0x10000000;
const GENERIC_WRITE = 0x40000000;
const READ_ONLY = 0x120089; // read data, attributes, extended attributes, read control, synchronize

function entry(aces, extra = {}) {
  return { path: 'C:\\example\\dir', owner: ME, reparse: false, aces, ...extra };
}

// ---- runnerSha ----------------------------------------------------------------------------------

test('runnerSha: an empty file has the SHA-256 of no bytes', (t) => {
  const dir = tempDir(t, 'zn-le2-');
  const f = path.join(dir, 'empty.js');
  fs.writeFileSync(f, '');
  assert.equal(runnerSha(f), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('runnerSha: hashes the raw bytes, not a text form of them', (t) => {
  const dir = tempDir(t, 'zn-le2-');
  const a = path.join(dir, 'abc.js');
  fs.writeFileSync(a, 'abc');
  assert.equal(runnerSha(a), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const crlf = path.join(dir, 'crlf.js');
  const lf = path.join(dir, 'lf.js');
  fs.writeFileSync(crlf, 'x\r\n');
  fs.writeFileSync(lf, 'x\n');
  assert.notEqual(runnerSha(crlf), runnerSha(lf));
  const bin = path.join(dir, 'bin.js');
  fs.writeFileSync(bin, Buffer.from([0x00, 0xff, 0xfe, 0x80]));
  assert.match(runnerSha(bin), /^[0-9a-f]{64}$/);
});

test('runnerSha: an empty string for a folder, an empty path or input that is not a path', (t) => {
  const dir = tempDir(t, 'zn-le2-');
  assert.equal(runnerSha(dir), '');
  assert.equal(runnerSha(''), '');
  assert.equal(runnerSha(undefined), '');
  assert.equal(runnerSha(null), '');
  assert.equal(runnerSha({}), '');
  assert.equal(runnerSha(path.join(dir, 'missing', 'runner.js')), '');
});

test('runnerSha: a path with a file in place of a folder gives an empty string', (t) => {
  const dir = tempDir(t, 'zn-le2-');
  const f = path.join(dir, 'file.js');
  fs.writeFileSync(f, 'x');
  assert.equal(runnerSha(path.join(f, 'runner.js')), '');
});

test('runnerSha: a link to a file hashes the file it leads to', { skip: process.platform === 'win32' && WIN_SKIP.LINKS }, (t) => {
  const dir = tempDir(t, 'zn-le2-');
  const f = path.join(dir, 'real.js');
  fs.writeFileSync(f, 'console.log(1);\n');
  const l = path.join(dir, 'link.js');
  fs.symlinkSync(f, l);
  assert.equal(runnerSha(l), runnerSha(f));
  const dangling = path.join(dir, 'dangling.js');
  fs.symlinkSync(path.join(dir, 'nothing.js'), dangling);
  assert.equal(runnerSha(dangling), '');
});

// ---- launcherDir ---------------------------------------------------------------------------------

test('launcherDir: the default is .zn/hooks under the given home', () => {
  const home = path.resolve('/example/home');
  assert.equal(launcherDir({ env: {}, home }), path.join(home, '.zn', 'hooks'));
});

test('launcherDir: with no home given it uses the home folder of the current user', () => {
  assert.equal(launcherDir({ env: {} }), path.join(os.homedir(), '.zn', 'hooks'));
});

test('launcherDir: ZN_HOME replaces ~/.zn and ZN_HOOK_DIR wins over both', () => {
  const home = path.resolve('/example/home');
  const znHome = path.resolve('/example/zn-home');
  const hookDir = path.resolve('/example/hook-dir');
  assert.equal(launcherDir({ env: { ZN_HOME: znHome }, home }), path.join(znHome, 'hooks'));
  assert.equal(launcherDir({ env: { ZN_HOME: znHome, ZN_HOOK_DIR: hookDir }, home }), hookDir);
  assert.equal(launcherDir({ env: { ZN_HOOK_DIR: hookDir }, home }), hookDir);
});

test('launcherDir: an empty ZN_HOOK_DIR or ZN_HOME counts as unset', () => {
  const home = path.resolve('/example/home');
  const znHome = path.resolve('/example/zn-home');
  assert.equal(launcherDir({ env: { ZN_HOOK_DIR: '' }, home }), path.join(home, '.zn', 'hooks'));
  assert.equal(launcherDir({ env: { ZN_HOME: '' }, home }), path.join(home, '.zn', 'hooks'));
  assert.equal(launcherDir({ env: { ZN_HOOK_DIR: '', ZN_HOME: znHome }, home }), path.join(znHome, 'hooks'));
});

test('launcherDir: relative ZN_HOOK_DIR and ZN_HOME are made absolute from the current folder', () => {
  const home = path.resolve('/example/home');
  assert.equal(launcherDir({ env: { ZN_HOOK_DIR: 'rel/hooks' }, home }), path.resolve('rel/hooks'));
  assert.equal(launcherDir({ env: { ZN_HOME: 'rel-home' }, home }), path.join(path.resolve('rel-home'), 'hooks'));
  assert.ok(path.isAbsolute(launcherDir({ env: { ZN_HOOK_DIR: '.' }, home })));
});

test('launcherDir: a trailing separator and dot segments in ZN_HOOK_DIR are normalised', () => {
  const home = path.resolve('/example/home');
  const want = path.resolve('/example/hook-dir');
  assert.equal(launcherDir({ env: { ZN_HOOK_DIR: want + path.sep }, home }), want);
  assert.equal(launcherDir({ env: { ZN_HOOK_DIR: path.join(want, 'sub', '..') }, home }), want);
});

test('launcherDir: without opts.env it reads process.env', (t) => {
  const prev = process.env.ZN_HOOK_DIR;
  t.after(() => { if (prev === undefined) delete process.env.ZN_HOOK_DIR; else process.env.ZN_HOOK_DIR = prev; });
  const want = path.resolve('/example/from-process-env');
  process.env.ZN_HOOK_DIR = want;
  assert.equal(launcherDir(), want);
  assert.equal(launcherDir({}), want);
  assert.equal(launcherFile('codex'), path.join(want, 'zn-hook-codex.sh'));
});

// ---- writableFix -----------------------------------------------------------------------------------

test('writableFix: the sticky bit alone, with no write bits at all, still gets the shared-folder notice', () => {
  assert.match(writableFix('/example/s', { uid: 1000, mode: 0o1000 }, 1000), /^\/example\/s is a shared folder \(sticky bit\)/);
  assert.match(writableFix('/example/s', { uid: 2000, mode: 0o1000 }, 1000), /shared folder/);
});

test('writableFix: only the sticky bit counts as shared, not setuid or setgid', () => {
  assert.equal(writableFix('/example/g', { uid: 1000, mode: 0o42775 }, 1000), 'To close it, run `chmod g-w,o-w /example/g`.');
  assert.equal(writableFix('/example/u', { uid: 1000, mode: 0o44775 }, 1000), 'To close it, run `chmod g-w,o-w /example/u`.');
});

test('writableFix: when you are root, a root folder is your own and gets chmod without sudo', () => {
  assert.equal(writableFix('/example/r', { uid: 0, mode: 0o40775 }, 0), 'To close it, run `chmod g-w,o-w /example/r`.');
});

test('writableFix: an undefined current user is not treated as your own (only null is the documented unknown)', () => {
  assert.match(writableFix('/example/x', { uid: 1000, mode: 0o40775 }, undefined), /belongs to another user/);
  assert.match(writableFix('/example/x', { uid: 0, mode: 0o40775 }, undefined), /belongs to root/);
});

test('writableFix: a uid that only looks equal as text is another user', () => {
  assert.match(writableFix('/example/x', { uid: 1000, mode: 0o40775 }, '1000'), /belongs to another user/);
});

test('writableFix: a path with a single quote is quoted for sh in both chmod forms', () => {
  const p = "/example/it's";
  assert.equal(writableFix(p, { uid: 1000, mode: 0o40775 }, 1000), "To close it, run `chmod g-w,o-w '/example/it'\\''s'`.");
  assert.ok(writableFix(p, { uid: 0, mode: 0o40775 }, 1000).includes("`sudo chmod g-w,o-w '/example/it'\\''s'`"));
});

test('writableFix: the shared and foreign texts name the path as given, without quotes', () => {
  assert.ok(writableFix('/example/my dir', { uid: 1000, mode: 0o41777 }, 1000).startsWith('/example/my dir is a shared folder'));
  assert.equal(writableFix('/example/my dir', { uid: 2000, mode: 0o40777 }, 1000),
    '/example/my dir belongs to another user: ask them (or the administrator) to close it, or choose another folder.');
});

test('writableFix: a stat with no mode is not shared and falls through to the owner checks', () => {
  assert.match(writableFix('/example/x', { uid: 1000 }, 1000), /^To close it/);
  assert.match(writableFix('/example/x', {}, 1000), /belongs to another user/);
});

test('writableFix: a missing stat throws a TypeError', () => {
  assert.throws(() => writableFix('/example/x', undefined, 1000), TypeError);
  assert.throws(() => writableFix('/example/x', null, 1000), TypeError);
});

// ---- winProblem ------------------------------------------------------------------------------------

test('winProblem: a clean entry has no problem for every kind, with or without an access list', () => {
  for (const kind of ['ancestor', 'leaf', 'file']) {
    assert.equal(winProblem(entry([]), ME, kind), null, kind);
    assert.equal(winProblem(entry(undefined), ME, kind), null, kind);
    assert.equal(winProblem(entry(null), ME, kind), null, kind);
  }
});

test('winProblem: a link wins over every other problem and is worded for each kind', () => {
  const bad = entry([{ sid: USERS, rights: GENERIC_ALL, type: 'Allow' }], { reparse: true, owner: OTHER });
  assert.equal(winProblem(bad, ME, 'file'), 'the launcher is a link');
  assert.equal(winProblem(bad, ME, 'leaf'), 'a link, junction or synced folder is in its path (C:\\example\\dir)');
  assert.equal(winProblem(bad, ME, 'ancestor'), 'a link, junction or synced folder is in its path (C:\\example\\dir)');
});

test('winProblem: a missing or empty owner is another user for each kind', () => {
  for (const owner of [undefined, null, '']) {
    assert.equal(winProblem(entry([], { owner }), ME, 'ancestor'), 'a folder above it (C:\\example\\dir) belongs to another user');
    assert.equal(winProblem(entry([], { owner }), ME, 'leaf'), 'it belongs to another user');
    assert.equal(winProblem(entry([], { owner }), ME, 'file'), 'the launcher file belongs to another user');
  }
});

test('winProblem: an empty user does not match an empty owner', () => {
  assert.equal(winProblem(entry([], { owner: '' }), '', 'leaf'), 'it belongs to another user');
});

test('winProblem: SYSTEM, Administrators and TrustedInstaller are trusted owners; Users is not', () => {
  for (const owner of [SYSTEM, ADMINS, TRUSTED_INSTALLER]) assert.equal(winProblem(entry([], { owner }), ME, 'leaf'), null, owner);
  assert.equal(winProblem(entry([], { owner: USERS }), ME, 'leaf'), 'it belongs to another user');
});

test('winProblem: the owner check is exact, so a SID with other case or spaces is another user', () => {
  assert.equal(winProblem(entry([], { owner: ME.toLowerCase() }), ME, 'leaf'), 'it belongs to another user');
  assert.equal(winProblem(entry([], { owner: ' ' + ME }), ME, 'leaf'), 'it belongs to another user');
});

test('winProblem: each risky right on its own is reported for a folder above the launcher', () => {
  for (const r of [DELETE_CHILD, DELETE, WRITE_DAC, WRITE_OWNER, GENERIC_ALL, GENERIC_WRITE]) {
    assert.equal(winProblem(entry([{ sid: USERS, rights: r, type: 'Allow' }]), ME, 'ancestor'),
      'a folder above it (C:\\example\\dir) can be changed by other users (' + USERS + ')', r.toString(16));
  }
});

test('winProblem: write and append data count for the launcher folder and file, not for a folder above', () => {
  for (const r of [WRITE_DATA, APPEND_DATA]) {
    assert.equal(winProblem(entry([{ sid: USERS, rights: r, type: 'Allow' }]), ME, 'ancestor'), null);
    assert.equal(winProblem(entry([{ sid: USERS, rights: r, type: 'Allow' }]), ME, 'leaf'), 'it can be changed by other users (' + USERS + ')');
    assert.equal(winProblem(entry([{ sid: USERS, rights: r, type: 'Allow' }]), ME, 'file'), 'the launcher file can be changed by other users (' + USERS + ')');
  }
});

test('winProblem: read-only and zero rights are fine for every kind', () => {
  for (const kind of ['ancestor', 'leaf', 'file']) {
    assert.equal(winProblem(entry([{ sid: USERS, rights: READ_ONLY, type: 'Allow' }]), ME, kind), null);
    assert.equal(winProblem(entry([{ sid: USERS, rights: 0, type: 'Allow' }]), ME, kind), null);
  }
});

test('winProblem: rights given as text or as a negative 32-bit number are read as an unsigned mask', () => {
  assert.match(winProblem(entry([{ sid: USERS, rights: String(DELETE), type: 'Allow' }]), ME, 'ancestor'), /can be changed/);
  assert.match(winProblem(entry([{ sid: USERS, rights: -1, type: 'Allow' }]), ME, 'ancestor'), /can be changed/);
  assert.equal(winProblem(entry([{ sid: USERS, rights: 'not a number', type: 'Allow' }]), ME, 'leaf'), null);
  assert.equal(winProblem(entry([{ sid: USERS, type: 'Allow' }]), ME, 'leaf'), null);
});

test('winProblem: the allow type is matched without case, and the number 0 or text "0" also means allow', () => {
  for (const type of ['allow', 'ALLOW', 'Allow', 0, '0']) {
    assert.match(winProblem(entry([{ sid: USERS, rights: GENERIC_ALL, type }]), ME, 'leaf'), /can be changed/, String(type));
  }
});

test('winProblem: deny entries and entries with an unknown type are skipped', () => {
  for (const type of ['Deny', 'deny', 1, '1', undefined, 'other']) {
    assert.equal(winProblem(entry([{ sid: USERS, rights: GENERIC_ALL, type }]), ME, 'leaf'), null, String(type));
  }
});

test('winProblem: entries for you and for trusted accounts are skipped, even with full rights', () => {
  for (const sid of [ME, SYSTEM, ADMINS, TRUSTED_INSTALLER, 'S-1-3-0', 'S-1-3-4']) {
    assert.equal(winProblem(entry([{ sid, rights: GENERIC_ALL, type: 'Allow' }]), ME, 'file'), null, sid);
  }
});

test('winProblem: an inherit-only entry is ignored above the launcher and for the file', () => {
  const ace = { sid: USERS, rights: GENERIC_ALL, type: 'Allow', inheritOnly: true, inh: 3 };
  assert.equal(winProblem(entry([ace]), ME, 'ancestor'), null);
  assert.equal(winProblem(entry([ace]), ME, 'file'), null);
});

test('winProblem: an inherit-only entry counts for the launcher folder only when files inherit it', () => {
  const base = { sid: USERS, rights: WRITE_DATA, type: 'Allow', inheritOnly: true };
  assert.equal(winProblem(entry([{ ...base, inh: 0 }]), ME, 'leaf'), null);
  assert.equal(winProblem(entry([{ ...base, inh: 1 }]), ME, 'leaf'), null); // folders only
  assert.equal(winProblem(entry([{ ...base }]), ME, 'leaf'), null); // no flags at all
  assert.equal(winProblem(entry([{ ...base, inh: 'junk' }]), ME, 'leaf'), null);
  assert.match(winProblem(entry([{ ...base, inh: 2 }]), ME, 'leaf'), /can be changed by other users/);
  assert.match(winProblem(entry([{ ...base, inh: 3 }]), ME, 'leaf'), /can be changed by other users/);
  assert.match(winProblem(entry([{ ...base, inh: '2' }]), ME, 'leaf'), /can be changed by other users/);
});

test('winProblem: the first risky entry is the one named, after safe ones are skipped', () => {
  const aces = [
    { sid: USERS, rights: GENERIC_ALL, type: 'Deny' },
    { sid: ME, rights: GENERIC_ALL, type: 'Allow' },
    { sid: USERS, rights: READ_ONLY, type: 'Allow' },
    { sid: OTHER, rights: DELETE, type: 'Allow' },
    { sid: USERS, rights: GENERIC_ALL, type: 'Allow' },
  ];
  assert.equal(winProblem(entry(aces), ME, 'leaf'), 'it can be changed by other users (' + OTHER + ')');
});

test('winProblem: an unknown kind is worded like the launcher folder and checks write data', () => {
  assert.equal(winProblem(entry([{ sid: USERS, rights: WRITE_DATA, type: 'Allow' }]), ME, 'something'), 'it can be changed by other users (' + USERS + ')');
  assert.equal(winProblem(entry([], { owner: OTHER }), ME, undefined), 'it belongs to another user');
});

test('winProblem: a missing entry throws a TypeError', () => {
  assert.throws(() => winProblem(undefined, ME, 'leaf'), TypeError);
  assert.throws(() => winProblem(null, ME, 'file'), TypeError);
});
