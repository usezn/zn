'use strict';
process.env.ZN_STATS = 'off';

// Windows: zn finds the system PowerShell, cmd.exe, the temporary folder of Windows and the drive of Windows through the name the kernel gives
// (\\?\GLOBALROOT\SystemRoot). The guard on far paths must let those through: each answer is the same with it and without it. On Windows the
// real system answers; elsewhere a stand-in disk (helpers/windows_disk.js) does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');

const WIN = process.platform === 'win32';
const LIB = path.join(__dirname, '..', 'lib');
const HELPER = path.join(__dirname, 'helpers', 'windows_disk.js');

/* The value of the JavaScript expression `ask` in a process with the guard (or without it); `lib` loads a file of the package. */
function answer(t, ask, { guard, disk, windir }) {
  const script = 'const fs = require("fs"); const lib = (f) => require(' + JSON.stringify(LIB + '/') + ' + f); ' +
    (guard ? 'lib("hooks/far-guard.js").installFarGuard(); ' : '') + 'process.stdout.write(JSON.stringify(' + ask + '));';
  const file = path.join(tempDir(t, 'zn-ask-'), 'ask.js');
  fs.writeFileSync(file, script);
  const r = spawnSync(process.execPath, [...(WIN ? [] : ['-r', HELPER]), file], { encoding: 'utf8', env: { ...process.env, ...(WIN ? {} : { ZN_TEST_DISK: disk, ZN_TEST_WINDIR: windir }) } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

function makeDisk(t, drive) {
  if (WIN) return { disk: null, windir: null };
  const disk = fs.realpathSync(tempDir(t, 'zn-disk-'));
  const put = (f) => { fs.mkdirSync(path.dirname(path.join(disk, f)), { recursive: true }); fs.writeFileSync(path.join(disk, f), ''); };
  for (const f of ['Temp/x', 'System32/cmd.exe', 'System32/WindowsPowerShell/v1.0/powershell.exe']) put(drive + '/Windows/' + f);
  for (const f of ['c/node/node.exe', 'c/Users/example/app/a.txt', 'c/Users/example/AppData/Local/Temp/x', 'unc/files.example/team/app/a.txt', 'unc/files.example/other/a.txt']) put(f);
  // Links to another computer: one in the Windows folder, one on the share the session works on.
  fs.symlinkSync('\\\\files.example\\team', path.join(disk, drive, 'Windows', 'Temp', 'out'));
  fs.symlinkSync('\\\\files.example\\other', path.join(disk, 'unc', 'files.example', 'team', 'app', 'out'));
  return { disk, windir: drive.toUpperCase() + ':\\Windows' };
}

const DRIVES = '"ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").filter((d) => !lib("broker/files.js").farPath(d + ":\\\\x"))';

for (const drive of WIN ? ['the real one'] : ['c', 'e']) {
  test('the Windows folder is found with the guard as without it (drive: ' + drive + ')', (t) => {
    const at = makeDisk(t, drive);
    for (const [what, ask, like] of [
      ['PowerShell', 'lib("exe.js").systemPowerShell()', /^[A-Z]:\\.+\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i],
      ['cmd.exe', 'lib("broker/run.js").systemCmdExe()', /^[A-Z]:\\.+\\System32\\cmd\.exe$/i],
      ['the temporary folders', 'lib("broker/markers.js").tempRoots()', /[A-Z]:\\\\Windows\\\\(?:Temp|SystemTemp)"/i],
      ['the drives looked up', DRIVES, WIN ? /C/ : new RegExp(drive.toUpperCase())],
      ['the folder itself', 'fs.realpathSync.native("\\\\\\\\?\\\\GLOBALROOT\\\\SystemRoot")', /^[A-Z]:\\Windows$/i],
      ['its name in the other device form', 'fs.existsSync("\\\\\\\\.\\\\GLOBALROOT\\\\SystemRoot\\\\System32")', /true/],
    ]) {
      const [free, guarded] = [false, true].map((guard) => answer(t, ask, { guard, ...at }));
      assert.deepEqual(guarded, free, what);
      assert.match(typeof free === 'string' ? free : JSON.stringify(free), like, what);
    }
  });
}

/* What reading each name gives, one after the other in one process: 'read', or the code of the error. */
const reads = (names, before = '') => '(() => { ' + before + 'return ' + JSON.stringify(names) + '.map((n) => { try { fs.statSync(n); return "read"; } catch (e) { return e.code; } }); })()';

test('a link in the Windows folder that leads away is still seen, whatever was asked before it', (t) => {
  const at = makeDisk(t, 'c');
  const ROOT = '\\\\?\\GLOBALROOT\\SystemRoot\\';
  let dir = 'Temp';
  if (WIN) {
    // A junction needs no right, and Q: is a drive that is not one of the user's.
    const real = fs.mkdtempSync(path.join(fs.realpathSync.native(ROOT + 'Temp'), 'zn-far-'));
    t.after(() => fs.rmSync(real, { recursive: true, force: true }));
    fs.writeFileSync(path.join(real, 'x'), '');
    fs.symlinkSync('Q:\\team', path.join(real, 'out'), 'junction');
    dir += '\\' + path.basename(real);
  }
  const link = ROOT + dir + '\\out\\a.txt';
  const plain = ROOT + dir + '\\x';
  assert.deepEqual(answer(t, reads([link, plain]), { guard: true, ...at }), ['EACCES', 'read']);
  // One process: a name that is not there, the folder beside it, and then the link.
  assert.deepEqual(answer(t, reads([ROOT + 'nothing\\x', ROOT + 'System32', link, plain, link]), { guard: true, ...at }), ['ENOENT', 'read', 'EACCES', 'read', 'EACCES']);
});

test('what only starts like the Windows folder stays closed', (t) => {
  const at = makeDisk(t, 'c');
  const names = [
    ...['GLOBALROOT', 'GLOBALROOT\\SystemRoot\\..\\Device\\Mup\\files.example\\team\\a.txt', 'GLOBALROOT\\SystemRootX\\a', 'GLOBALROOT\\SystemRoot\\..\\..\\UNC\\files.example\\team\\app\\a.txt',
      'GLOBALROOT\\Device\\Mup\\files.example\\team\\a.txt', 'UNC\\files.example\\team\\app\\a.txt', 'UNC\\files.example', 'C:\\..\\UNC\\files.example\\team',
      'globalroot\\systemroot\\..\\device\\mup\\files.example\\team\\a.txt', 'GLOBALROOT\\SystemRoot\\System32\\..\\..\\..\\Device\\Mup\\files.example\\team\\a.txt',
      'GLOBALROOT\\??\\UNC\\files.example\\team\\a.txt', 'GLOBALROOT\\SystemRoot.', 'GLOBALROOT\\SystemRoot:x'].map((n) => '\\\\?\\' + n),
    '\\\\.\\GLOBALROOT\\Device\\Mup\\files.example\\team\\a.txt', '\\\\.\\UNC\\files.example\\team\\a.txt', '\\\\?\\UNC\\\\files.example\\team\\a.txt', '//?/UNC/files.example/team/a.txt'];
  const asked = answer(t, reads(names), { guard: true, ...at });
  assert.deepEqual(names.map((n, i) => n + ' ' + asked[i]), names.map((n) => n + ' EACCES'));
});

test('a session on a share is served in the long form of its name too, and only on that share', (t) => {
  const at = makeDisk(t, 'c');
  const near = 'lib("broker/files.js").nearTo(["\\\\\\\\files.example\\\\team\\\\app"]); ';
  if (WIN) {
    // The shares of this computer stand for the session's own (an account may have no right to them: the answer is then that error, both times).
    const own = ['\\\\localhost\\C$\\Windows', '\\\\?\\UNC\\localhost\\C$\\Windows', '\\\\?\\UNC\\localhost\\C$\\Windows\\System32', '\\\\?\\UNC\\127.0.0.1\\C$\\Windows'];
    const [free, guarded] = [false, true].map((guard) => answer(t, reads(own, near), { guard, ...at }));
    assert.deepEqual(guarded, free);
    const others = ['\\\\files.example\\other\\a.txt', '\\\\?\\UNC\\files.example\\other\\a.txt', '\\\\?\\UNC\\files.example\\team\\..\\other\\a.txt'];
    assert.deepEqual(answer(t, reads(others, near), { guard: true, ...at }), others.map(() => 'EACCES'));
    return;
  }
  const read = (n) => '(() => { ' + near + 'try { return fs.realpathSync.native(' + JSON.stringify(n) + '); } catch (e) { return e.code; } })()';
  // Windows lets no .. climb above the share in the short form (the name is then a missing one on the same share); in the long form it does.
  for (const [start, up] of [['\\\\files.example\\', 'ENOENT'], ['\\\\?\\UNC\\files.example\\', 'EACCES']]) {
    assert.equal(answer(t, read(start + 'team\\app\\a.txt'), { guard: true, ...at }), '\\\\files.example\\team\\app\\a.txt', start);
    assert.equal(answer(t, read(start + 'team'), { guard: true, ...at }), '\\\\files.example\\team', start);
    assert.equal(answer(t, read(start + 'other\\a.txt'), { guard: true, ...at }), 'EACCES', start);
    assert.equal(answer(t, read(start + 'team\\..\\other\\a.txt'), { guard: true, ...at }), up, start);
    // A link on that share to another one is seen, before and after the file beside it.
    const link = start + 'team\\app\\out\\a.txt';
    assert.deepEqual(answer(t, reads([link, start + 'team\\app\\a.txt', link], near), { guard: true, ...at }), ['EACCES', 'read', 'EACCES'], start);
  }
});
