'use strict';
/*
 * Hints after a global install: `npm install -g zn-gate` makes the messages name `zn`; a temporary copy (npx) and a
 * project install keep the npx form. Every folder is inside a temporary folder; nothing real is read or changed.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./helpers/tmp');
const { znCommand, znOrNpx, hintText, runsFromGlobalInstall } = require('../lib/zn-command');

const NO_PATH = { PATH: '', PATHEXT: '.COM;.EXE;.BAT;.CMD' };

function mkdirs(...parts) {
  fs.mkdirSync(path.join(...parts), { recursive: true });
  return path.join(...parts);
}

test('a copy under a global prefix (no package.json above node_modules) is global', (t) => {
  const root = tempDir(t, 'zn-hints-');
  const lib = mkdirs(root, 'prefix', 'lib', 'node_modules', 'zn-gate', 'lib');
  assert.equal(runsFromGlobalInstall(lib), true);
});

test('a project install (package.json above node_modules) is not global', (t) => {
  const root = tempDir(t, 'zn-hints-');
  const proj = mkdirs(root, 'proj');
  fs.writeFileSync(path.join(proj, 'package.json'), '{}\n');
  const lib = mkdirs(proj, 'node_modules', 'zn-gate', 'lib');
  assert.equal(runsFromGlobalInstall(lib), false);
});

test('an npx cache copy is not global', (t) => {
  const root = tempDir(t, 'zn-hints-');
  const lib = mkdirs(root, 'npm-cache', '_npx', 'abc123', 'node_modules', 'zn-gate', 'lib');
  assert.equal(runsFromGlobalInstall(lib), false);
});

test('a folder that is not a node_modules install is not global', (t) => {
  const root = tempDir(t, 'zn-hints-');
  const lib = mkdirs(root, 'checkout', 'packages', 'zn-gate', 'lib');
  assert.equal(runsFromGlobalInstall(lib), false);
});

test('znCommand names zn for a global copy, npx for a copy that is not', () => {
  assert.equal(znCommand('init', { global: true, platform: 'linux', env: NO_PATH }), 'zn init');
  assert.equal(znCommand('', { global: true, platform: 'linux', env: NO_PATH }), 'zn');
  assert.equal(znCommand('init', { global: false, platform: 'linux', env: NO_PATH }), 'npx -y zn-gate' + ' init');
  assert.equal(znCommand('init', { global: true, platform: 'win32', env: NO_PATH }), 'zn.cmd init');
  assert.equal(znCommand('init', { global: false, platform: 'win32', env: NO_PATH }), 'npx.cmd -y zn-gate' + ' init');
});

test('znOrNpx keeps the unversioned npx form when zn is not global', () => {
  assert.equal(znOrNpx('secret set NAME', { global: false, platform: 'linux', env: NO_PATH }), 'npx -y zn-gate secret set NAME');
  assert.equal(znOrNpx('secret set NAME', { global: false, platform: 'win32', env: NO_PATH }), 'npx.cmd -y zn-gate secret set NAME');
  assert.equal(znOrNpx('secret set NAME', { global: true, platform: 'linux', env: NO_PATH }), 'zn secret set NAME');
  assert.equal(znOrNpx('secret set NAME', { global: true, platform: 'win32', env: NO_PATH }), 'zn.cmd secret set NAME');
});

test('hintText rewrites the npx form in prose and in code spans for a global copy', () => {
  const text = 'run `npx -y zn-gate init` then npx -y zn-gate@1.18.0 check, or see the docs.';
  assert.equal(hintText(text, 'linux', { global: true }), 'run `zn init` then zn check, or see the docs.');
  assert.equal(hintText(text, 'win32', { global: true }), 'run `zn.cmd init` then zn.cmd check, or see the docs.');
});

test('hintText leaves an npx copy with the npx form (Windows shim only)', () => {
  const text = 'run `npx -y zn-gate init` then npx -y zn-gate check';
  assert.equal(hintText(text, 'linux', { global: false }), text);
  assert.equal(hintText(text, 'win32', { global: false }), 'run `npx.cmd -y zn-gate init` then npx -y zn-gate check');
});

test('hintText does not touch words that only end in npx or zn-gate', () => {
  const text = 'the xnpx -y zn-gate-plugin name stays';
  assert.equal(hintText(text, 'linux', { global: true }), text);
});

test('znOrNpx for the commands check, hooks and uninstall name: npx form without a global install, zn with one', () => {
  for (const args of ['env shadow .env', 'unlock', 'lock', 'init', 'uninstall']) {
    assert.equal(znCommand(args, { global: false, platform: 'linux', env: NO_PATH }), 'npx -y zn-gate ' + args);
    assert.equal(znCommand(args, { global: true, platform: 'linux', env: NO_PATH }), 'zn ' + args);
  }
});

test('znCommand never prints a pinned version in the npx form', () => {
  assert.doesNotMatch(znCommand('unlock', { global: false, platform: 'linux', env: NO_PATH }), /@/);
});
