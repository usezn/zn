'use strict';
process.env.ZN_STATS = 'off';

// A command that a message tells the person to type must work in their shell: PowerShell on Windows, a POSIX shell
// elsewhere. `VAR=value command` and `mkdir -p`, `echo export` are POSIX only.

const test = require('node:test');
const assert = require('node:assert/strict');
const launcher = require('../lib/agents/launcher');
const { _internal: { permissionAdvice } } = require('../lib/init-guide');

function asPlatform(value, fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value, configurable: true });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

test('Antigravity space-in-home hint: an environment prefix on POSIX, the variable set first on Windows', () => {
  const posix = launcher.spaceMessage('/home/a b/.zn/x', { platform: 'linux' });
  assert.match(posix, /`ZN_HOOK_DIR=<that folder> zn hooks install antigravity`/);
  const win = launcher.spaceMessage('C:\\Users\\a b\\.zn\\x', { platform: 'win32' });
  assert.match(win, /`\$env:ZN_HOOK_DIR = "<that folder>"; zn\.cmd hooks install antigravity`/);
  assert.doesNotMatch(win, /`ZN_HOOK_DIR=/);
  assert.equal(launcher.hookDirInstallCommand('darwin'), 'ZN_HOOK_DIR=<that folder> zn hooks install antigravity');
});

test('permissionAdvice: PowerShell commands on win32, mkdir and echo export elsewhere', () => {
  const args = { prefix: 'C:\\example\\npm', env: {}, todo: [{ name: 'Claude Code', steps: [{ needsGlobal: true }] }], shell: '' };
  const win = asPlatform('win32', () => permissionAdvice(args));
  assert.match(win, /\(PowerShell\):/);
  assert.match(win, /New-Item -ItemType Directory -Force "\$env:USERPROFILE\\npm-global"/);
  assert.match(win, /npm config set prefix "\$env:USERPROFILE\\npm-global"/);
  assert.match(win, /SetEnvironmentVariable\('Path'/);
  assert.doesNotMatch(win, /mkdir -p|echo 'export|\.bashrc|\.zshrc/);
  for (const platform of ['linux', 'darwin']) {
    const text = asPlatform(platform, () => permissionAdvice({ ...args, shell: '/bin/bash' }));
    assert.match(text, /mkdir -p ~\/\.npm-global && npm config set prefix ~\/\.npm-global/);
    assert.match(text, /echo 'export PATH=/);
    assert.doesNotMatch(text, /New-Item|PowerShell/);
  }
});
