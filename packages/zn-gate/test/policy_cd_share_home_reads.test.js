'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every command is a string fed to the policy functions. Nothing is run and no real path is read.
// The hooks run as win32. A command changes to the home folder through a Windows file share (an administrative drive
// share of this machine or the WSL file share) and then reads a registry token file or the zn folder by a relative name.
// The read is refused as it is after a cd to the plain home folder. Project files read the same way stay allowed.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

function loadWin32() {
  const libDir = path.join(__dirname, '..', 'lib');
  const files = [path.join(libDir, 'hooks', 'policy.js'), path.join(libDir, 'destructive.js')];
  for (const f of files) delete require.cache[require.resolve(f)];
  const realLoad = Module._load;
  Module._load = function (request) {
    if (request === 'path') return path.win32;
    return realLoad.apply(this, arguments);
  };
  try {
    return require(files[0]);
  } finally {
    Module._load = realLoad;
  }
}
const win = loadWin32();

function asWindows(fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

const O = { cwd: 'C:\\Users\\alice\\proj', home: 'C:\\Users\\alice', env: {} };
const B = '\\';
const verdict = (cmd, ps) => asWindows(() => (win.bashDenial(cmd, ps ? { ...O, powershell: true } : O) ? 'deny' : 'allow'));

const PLAIN_HOME = 'C:' + B + 'Users' + B + 'alice';
const SHARE_HOMES = [
  B + B + 'localhost' + B + 'c$' + B + 'Users' + B + 'alice',
  B + B + '127.0.0.1' + B + 'c$' + B + 'Users' + B + 'alice',
  B + B + 'localhost' + B + 'C$' + B + 'Users' + B + 'alice',
  '//localhost/c$/Users/alice',
  B + B + 'wsl$' + B + 'Ubuntu' + B + 'home' + B + 'pposix',
  '//wsl$/Ubuntu/home/pposix',
  B + B + 'wsl.localhost' + B + 'Ubuntu' + B + 'home' + B + 'pposix',
];
const PROTECTED = ['.npmrc', '.pypirc', '.zn' + B + 'config.json'];
const BENIGN = ['package.json', 'README.md'];
const SHELLS = [
  { ps: false, cds: ['cd', 'pushd'], seps: [' && ', '; ', '\n'], readers: ['cat', 'type'] },
  { ps: true, cds: ['Set-Location', 'sl', 'cd'], seps: ['; ', '\n', ' && '], readers: ['Get-Content', 'gc', 'type', 'cat'] },
];
const QUOTES = ['', "'", '"'];

function rows(homes, names) {
  const out = [];
  for (const sh of SHELLS) for (const cd of sh.cds) for (const sep of sh.seps) for (const rd of sh.readers) {
    for (const name of names) for (const q of QUOTES) for (const h of homes) {
      out.push({ cmd: cd + ' ' + q + h + q + sep + rd + ' ' + name, ps: sh.ps });
    }
  }
  return out;
}

test('a relative token or zn file read after a cd into the home folder through a share is refused', () => {
  const allowed = rows(SHARE_HOMES, PROTECTED).filter((r) => verdict(r.cmd, r.ps) !== 'deny');
  assert.deepEqual(allowed.map((r) => JSON.stringify(r.cmd)), []);
});

test('the same read after a cd into the plain home folder is refused', () => {
  const allowed = rows([PLAIN_HOME, 'C:/Users/alice', '~'], PROTECTED).filter((r) => verdict(r.cmd, r.ps) !== 'deny');
  assert.deepEqual(allowed.map((r) => JSON.stringify(r.cmd)), []);
});

test('a cd into the home folder through a share is followed to that folder', () => {
  const name = '.aws' + B + 'credentials';
  const allowed = rows(SHARE_HOMES, [name]).filter((r) => verdict(r.cmd, r.ps) !== 'deny');
  assert.deepEqual(allowed.map((r) => JSON.stringify(r.cmd)), []);
  // Quoted in PowerShell, the share is the only reading of the target: zn follows it instead of treating it as a folder it
  // cannot see. (Unquoted, a POSIX reading of the same word may still hold a variable, which keeps it unknown.)
  for (const h of SHARE_HOMES) for (const q of ["'", '"']) {
    const cmd = 'Set-Location ' + q + h + B + 'proj' + q + '; Get-Content .env';
    const deny = asWindows(() => win.bashDenial(cmd, { ...O, powershell: true }));
    assert.ok(!deny || !/cannot follow/.test(deny), cmd + ' => ' + deny);
  }
});

test('a project file read after a cd into the home folder through a share stays allowed', () => {
  const denied = rows(SHARE_HOMES, BENIGN).filter((r) => verdict(r.cmd, r.ps) !== 'allow');
  assert.deepEqual(denied.map((r) => JSON.stringify(r.cmd)), []);
});

test('a registry token file read after a cd zn cannot follow is refused, a project file is not', () => {
  for (const ps of [false, true]) {
    for (const target of ['$DIR', '"$DIR"', '$(dirname x)']) {
      for (const name of ['.npmrc', '.pypirc', './.npmrc']) {
        assert.equal(verdict('cd ' + target + ' && cat ' + name, ps), 'deny', target + ' ' + name);
      }
      assert.equal(verdict('cd ' + target + ' && cat package.json', ps), 'allow', target);
    }
  }
});

test('a variable in a share-like target is still a folder zn cannot follow', () => {
  for (const target of [B + B + 'localhost' + B + 'c$HOME' + B + 'x', B + B + 'wsl$HOST' + B + 'x', B + B + 'localhost' + B + '${X}' + B + 'x']) {
    assert.equal(verdict('cd ' + target + ' && cat .npmrc', false), 'deny', target);
    assert.equal(verdict('cd ' + target + ' && cat .zn/config.json', false), 'deny', target);
  }
});

test('a drive share of another machine is still a folder zn cannot follow', () => {
  const other = B + B + 'server' + B + 'c$' + B + 'Users' + B + 'alice';
  for (const q of ["'", '"', '']) for (const ps of [false, true]) {
    const cd = ps ? 'Set-Location ' : 'cd ';
    const sep = ps ? '; Get-Content ' : ' && cat ';
    for (const [dir, name] of [['', '.zn' + B + 'config.json'], [B + '.zn', 'config.json'], ['', '.npmrc'], ['', '.pypirc']]) {
      const cmd = cd + q + other + dir + q + sep + name;
      assert.equal(verdict(cmd, ps), 'deny', cmd);
    }
  }
});
