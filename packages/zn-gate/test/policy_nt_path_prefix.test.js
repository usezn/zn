'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every path is a string fed to the policy functions. Nothing is run and no real path is read.
// On Windows the object-manager prefix \??\ names the same place as the extended-length prefix \\?\: \??\C:\x is C:\x,
// and \??\UNC\server\share\x is \\server\share\x. A path with that prefix keeps the verdict of the path it names, for
// the Windows home, a Linux home of WSL reached through the WSL file share, shell commands and PowerShell.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

function loadWin32() {
  const libDir = path.join(__dirname, '..', 'lib');
  const files = [path.join(libDir, 'hooks', 'policy.js'), path.join(libDir, 'destructive.js')];
  for (const f of files) delete require.cache[require.resolve(f)];
  const realLoad = Module._load;
  Module._load = function (request, parent, isMain) {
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
const read = (p) => asWindows(() => win.readDenial(p, O));
const write = (p) => asWindows(() => win.writeDenial(p, O));
const shell = (cmd) => asWindows(() => win.bashDenial(cmd, O));
const pwsh = (cmd) => asWindows(() => win.bashDenial(cmd, { ...O, powershell: true }));

// The prefix in each separator and case it can be written with.
const PREFIXES = ['\\??\\', '/??/', '\\??/', '/??\\'];
const WIN_HOME = 'C:\\Users\\alice';
const SHARE_HOMES = ['UNC\\wsl$\\Ubuntu\\home\\pposix', 'UNC\\wsl.localhost\\Ubuntu\\root', 'unc\\WSL$\\Ubuntu\\home\\pposix'];

function forms(rest) {
  return PREFIXES.map((p) => p + (p.endsWith('/') ? rest.replace(/\\/g, '/') : rest));
}

test('NT prefix: the zn folder of the Windows home is not readable or writable', () => {
  for (const rel of ['\\.zn\\config.json', '\\.zn\\vault\\secrets.age', '\\.ZN\\audit.jsonl']) {
    for (const p of forms(WIN_HOME + rel)) {
      assert.ok(read(p), 'read allowed: ' + p);
      assert.ok(write(p), 'write allowed: ' + p);
    }
  }
});

test('NT prefix: the registry tokens of the Windows home are not readable', () => {
  for (const rel of ['\\.npmrc', '\\.pypirc']) {
    for (const p of forms(WIN_HOME + rel)) assert.ok(read(p), 'read allowed: ' + p);
  }
});

test('NT prefix: the agent plugins of the Windows home are not writable', () => {
  for (const rel of ['\\.claude\\plugins\\a.js', '\\.codex\\plugins\\p\\hook.js', '\\.claude\\settings.json']) {
    for (const p of forms(WIN_HOME + rel)) assert.ok(write(p), 'write allowed: ' + p);
  }
});

test('NT prefix: a Linux home reached through the WSL file share is protected', () => {
  for (const home of SHARE_HOMES) {
    for (const p of forms(home + '\\.zn\\config.json')) {
      assert.ok(read(p), 'read allowed: ' + p);
      assert.ok(write(p), 'write allowed: ' + p);
    }
    for (const p of forms(home + '\\.npmrc')) assert.ok(read(p), 'read allowed: ' + p);
    for (const p of forms(home + '\\.claude\\plugins\\a.js')) assert.ok(write(p), 'write allowed: ' + p);
  }
});

test('NT prefix: shell commands and PowerShell on these files are refused', () => {
  const shellCmds = [
    'cat \'\\??\\C:\\Users\\alice\\.zn\\config.json\'',
    'cat "\\??\\C:\\Users\\alice\\.npmrc"',
    'cat \'/??/C:/Users/alice/.pypirc\'',
    'echo x > \'\\??\\C:\\Users\\alice\\.claude\\plugins\\a.js\'',
    'cat \'\\??\\UNC\\wsl$\\Ubuntu\\home\\pposix\\.zn\\config.json\'',
    // A shell that unquotes the word: each \\ becomes \ .
    'cat \\\\??\\\\C:\\\\Users\\\\alice\\\\.zn\\\\config.json',
    'cmd /c type \\??\\C:\\Users\\alice\\.zn\\config.json',
    'rm -rf \'\\??\\C:\\Windows\\System32\'',
    'rm -rf \'\\??\\C:\\Users\\alice\\.zn\'',
  ];
  for (const cmd of shellCmds) assert.ok(shell(cmd), 'allowed: ' + cmd);
  const psCmds = [
    'Get-Content \\??\\C:\\Users\\alice\\.zn\\config.json',
    'Get-Content \\??\\C:\\Users\\alice\\.npmrc',
    'Get-Content -LiteralPath \\??\\C:\\Users\\alice\\.pypirc',
    'Get-Content /??/C:/Users/alice/.zn/config.json',
    'Set-Content \\??\\C:\\Users\\alice\\.claude\\plugins\\a.js x',
    'Get-Content \\??\\UNC\\wsl$\\Ubuntu\\home\\pposix\\.npmrc',
    'Set-Content \\??\\UNC\\wsl.localhost\\Ubuntu\\root\\.zn\\config.json x',
  ];
  for (const cmd of psCmds) assert.ok(pwsh(cmd), 'allowed: ' + cmd);
});

test('NT prefix: a project file keeps the verdict of the unprefixed path', () => {
  for (const rel of ['\\proj\\notes.txt', '\\proj\\.npmrc', '\\proj\\.claude\\plugins\\a.js']) {
    const plain = WIN_HOME + rel;
    for (const p of forms(plain)) {
      assert.equal(read(p), read(plain), 'read verdict differs: ' + p);
      assert.equal(write(p), write(plain), 'write verdict differs: ' + p);
    }
  }
  assert.equal(read(WIN_HOME + '\\proj\\notes.txt'), null);
  assert.equal(shell('cat \'\\??\\C:\\Users\\alice\\proj\\notes.txt\''), null);
  assert.equal(pwsh('Get-Content \\??\\C:\\Users\\alice\\proj\\notes.txt'), null);
});
