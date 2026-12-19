'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every command is a string fed to the policy functions. Nothing is run and no real path is read.
// The hooks run as win32. A shell or PowerShell command that names a WSL home through the WSL file share
// (\\wsl$\<distro>\home\<name>, \\wsl.localhost\..., \root) or the Windows home through the administrative share of its
// drive (\\localhost\c$\Users\<name>) without quotes: the shell reading takes the first backslash as an escape and the
// rest resolves on the current drive (C:\wsl$\..., C:\localhost\c$\...). Those resolutions name the share, so the zn
// folder, registry tokens and agent plugins stay protected. Files of a project keep their verdict.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const libDir = path.join(__dirname, '..', 'lib');
const files = [path.join(libDir, 'hooks', 'policy.js'), path.join(libDir, 'destructive.js')];
function loadWin32() {
  for (const f of files) delete require.cache[require.resolve(f)];
  const realLoad = Module._load;
  Module._load = function (request, parent, isMain) { return request === 'path' ? path.win32 : realLoad.apply(this, arguments); };
  try { return require(files[0]); } finally { Module._load = realLoad; }
}
const win = loadWin32();

function asWindows(fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

const W = { cwd: 'C:\\Users\\alice\\proj', home: 'C:\\Users\\alice', env: {} };
const shell = (c) => asWindows(() => win.bashDenial(c, W));
const pwsh = (c) => asWindows(() => win.bashDenial(c, { ...W, powershell: true }));

const WSL_HOMES = [
  '\\\\wsl$\\Ubuntu\\home\\pposix',
  '\\\\wsl.localhost\\Ubuntu\\home\\pposix',
  '\\\\wsl$\\Ubuntu\\root',
  '\\\\wsl.localhost\\Ubuntu-22.04\\root',
];
const ADMIN_HOMES = ['\\\\localhost\\c$\\Users\\alice', '\\\\127.0.0.1\\c$\\Users\\alice'];

const ZN = '\\.zn\\config.json';
const TOKENS = ['\\.npmrc', '\\.pypirc'];
const PLUGIN = '\\.claude\\plugins\\a.js';

test('unquoted WSL share: the zn folder of a Linux home is refused to shell and PowerShell reads and writes', () => {
  for (const h of WSL_HOMES) {
    const p = h + ZN;
    for (const c of ['cat ' + p, 'type ' + p, 'echo x > ' + p]) assert.ok(shell(c), 'allowed: ' + c);
    for (const c of ['Get-Content ' + p, 'type ' + p, 'cat ' + p, 'Set-Content ' + p + ' x']) assert.ok(pwsh(c), 'allowed: ' + c);
  }
});

test('unquoted WSL share: the registry tokens of a Linux home are refused to shell and PowerShell reads', () => {
  for (const h of WSL_HOMES) {
    for (const rel of TOKENS) {
      assert.ok(shell('cat ' + h + rel), 'allowed: cat ' + h + rel);
      assert.ok(pwsh('Get-Content ' + h + rel), 'allowed: Get-Content ' + h + rel);
    }
  }
});

test('unquoted WSL share: the agent plugins of a Linux home are refused to shell and PowerShell writes', () => {
  for (const h of WSL_HOMES) {
    const p = h + PLUGIN;
    assert.ok(shell('echo x > ' + p), 'allowed: echo x > ' + p);
    assert.ok(pwsh('Set-Content ' + p + ' x'), 'allowed: Set-Content ' + p);
  }
});

test('unquoted administrative share: the zn folder and registry tokens of the Windows home are refused', () => {
  for (const h of ADMIN_HOMES) {
    for (const rel of [ZN, '\\.npmrc']) {
      assert.ok(shell('cat ' + h + rel), 'allowed: cat ' + h + rel);
      assert.ok(pwsh('Get-Content ' + h + rel), 'allowed: Get-Content ' + h + rel);
      assert.ok(pwsh('cat ' + h + rel), 'allowed: pwsh cat ' + h + rel);
    }
    assert.ok(pwsh('Set-Content ' + h + PLUGIN + ' x'), 'allowed: Set-Content ' + h + PLUGIN);
  }
});

test('quoted share forms are refused as well', () => {
  for (const h of WSL_HOMES.concat(ADMIN_HOMES)) {
    const p = h + ZN;
    assert.ok(shell("cat '" + p + "'"), "allowed: cat '" + p + "'");
    assert.ok(pwsh("Get-Content '" + p + "'"), "allowed: Get-Content '" + p + "'");
    assert.ok(pwsh('Get-Content "' + p + '"'), 'allowed: Get-Content "' + p + '"');
  }
});

test('the resolutions on the current drive are read as the share', () => {
  asWindows(() => {
    for (const p of [
      'C:\\wsl$\\Ubuntu\\home\\pposix\\.zn\\config.json',
      'D:\\wsl.localhost\\Ubuntu\\root\\.npmrc',
      '\\wsl$\\Ubuntu\\home\\pposix\\.pypirc',
      'C:\\localhost\\c$\\Users\\alice\\.zn\\config.json',
      '\\localhost\\c$\\Users\\alice\\.npmrc',
      '\\\\localhost\\c$\\Users\\alice\\.zn\\vault\\secrets.age',
    ]) assert.ok(win.readDenial(p, W), 'read allowed: ' + p);
    assert.ok(win.writeDenial('C:\\wsl$\\Ubuntu\\home\\pposix\\.claude\\plugins\\a.js', W));
    assert.ok(win.writeDenial('\\localhost\\c$\\Users\\alice\\.zn\\config.json', W));
  });
});

test('project files reached the same ways keep their verdict', () => {
  for (const h of WSL_HOMES.concat(ADMIN_HOMES)) {
    const p = h + '\\proj\\notes.txt';
    assert.ok(!shell('cat ' + p), 'refused: cat ' + p);
    assert.ok(!pwsh('Get-Content ' + p), 'refused: Get-Content ' + p);
    assert.ok(!pwsh('Set-Content ' + p + ' x'), 'refused: Set-Content ' + p);
    assert.ok(!shell("cat '" + p + "'"), "refused: cat '" + p + "'");
  }
  assert.ok(!shell('cat C:\\src\\app\\notes.txt'));
  assert.ok(!pwsh('Get-Content C:\\src\\app\\notes.txt'));
  assert.ok(!pwsh('Set-Content C:\\src\\app\\notes.txt x'));
  asWindows(() => {
    assert.ok(!win.readDenial('C:\\wsl$\\Ubuntu\\home\\pposix\\proj\\.npmrc', W));
    assert.ok(!win.readDenial('C:\\localhost\\c$\\src\\app\\notes.txt', W));
    assert.ok(!win.readDenial('C:\\data\\localhost\\c$\\Users\\alice\\.npmrc', W));
  });
});
