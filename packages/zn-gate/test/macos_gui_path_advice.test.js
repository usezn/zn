'use strict';
// An agent started from the macOS Dock gets launchd's short PATH: the project hook cannot find zn or node and blocks. The text says
// why and what to do on a Mac only; the generated shell no longer needs `readlink -f` (macOS before 12.3 has none).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const launcher = require('../lib/agents/launcher');
const { _internal: { permissionAdvice } } = require('../lib/init-guide');

const skip = process.platform === 'win32' ? { skip: 'POSIX shell only' } : {};

function runWithEmptyPath(t, cmd) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-gui-path-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  for (const sh of ['/bin/sh', '/usr/bin/sh']) if (fs.existsSync(sh)) { fs.symlinkSync(sh, path.join(bin, 'sh')); break; }
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj);
  // The PATH holds only a folder with sh: no zn and no node, like the PATH of a program started by launchd.
  return spawnSync('/bin/sh', ['-c', cmd], { cwd: proj, env: { PATH: bin, HOME: root }, encoding: 'utf8' });
}

test('darwin: zn and node not found names the Dock cause and the terminal fix, and still blocks', skip, (t) => {
  const r = runWithEmptyPath(t, launcher.projectShCommand('codex', 'PreToolUse', { platform: 'darwin' }));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /was not found on the PATH/);
  assert.match(r.stderr, /Dock, Finder or Spotlight/);
  assert.match(r.stderr, /start it again from a terminal/);
  assert.doesNotMatch(r.stderr, /Ask the user to run `npm install -g zn-gate`/);
});

test('darwin: the Antigravity form (no space) says it too and blocks', skip, (t) => {
  const cmd = launcher.projectShCommand('antigravity', undefined, { platform: 'darwin' });
  assert.ok(!/\s/.test(cmd.slice(6)));
  const r = runWithEmptyPath(t, cmd);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Dock, Finder or Spotlight/);
  assert.match(r.stdout, /"decision":"deny"/);
});

test('non-darwin: the text is unchanged', skip, (t) => {
  for (const platform of ['linux', 'win32']) {
    const r = runWithEmptyPath(t, launcher.projectShCommand('codex', 'PreToolUse', { platform }));
    assert.equal(r.status, 2, platform);
    assert.match(r.stderr, /Ask the user to run `npm install -g zn-gate` in their terminal\./, platform);
    assert.doesNotMatch(r.stderr, /Dock/, platform);
  }
});

test('the warning of an event that cannot block carries the Mac advice on darwin only', () => {
  const mac = launcher.projectShCommand('claude-code', 'PostToolUse', { platform: 'darwin' });
  const lin = launcher.projectShCommand('claude-code', 'PostToolUse', { platform: 'linux' });
  assert.match(mac, /Dock, Finder or Spotlight/);
  assert.doesNotMatch(lin, /Dock/);
});

test('the generated shell never uses readlink -f, for any agent, system or event', () => {
  for (const agent of ['claude-code', 'codex', 'cursor', 'antigravity', 'copilot', 'gemini']) {
    for (const platform of ['darwin', 'linux', 'win32']) {
      let cmd;
      try { cmd = launcher.projectShCommand(agent, 'PreToolUse', { platform }); } catch (_) { continue; }
      assert.doesNotMatch(cmd, /readlink -f|realpath/, agent + ' ' + platform);
      assert.match(cmd, /readlink(\s|\$\{IFS\})--/, agent + ' ' + platform);
    }
  }
});

test('a guard written on one system is still the exact guard on the other', () => {
  const lin = launcher.projectShCommand('codex', 'PreToolUse', { platform: 'linux' });
  const mac = launcher.projectShCommand('codex', 'PreToolUse', { platform: 'darwin' });
  assert.notEqual(lin, mac);
  assert.equal(launcher.isProjectGuardExact(lin, 'codex', 'darwin'), true);
  assert.equal(launcher.isProjectGuardExact(mac, 'codex', 'linux'), true);
  assert.equal(launcher.isProjectGuard(mac, 'codex'), true);
});

test('init: on a Mac the EACCES advice says an agent started from the Dock does not read ~/.zshrc', () => {
  const real = process.platform;
  const set = (p) => Object.defineProperty(process, 'platform', { value: p });
  try {
    set('darwin');
    const mac = permissionAdvice({ prefix: '', env: {}, todo: [], shell: '/bin/zsh' });
    assert.match(mac, />> ~\/\.zshrc\n/);
    assert.match(mac, /Dock, Finder or Spotlight does not read that file/);
    assert.match(mac, /start it from a terminal/);
    set('linux');
    assert.doesNotMatch(permissionAdvice({ prefix: '', env: {}, todo: [], shell: '/bin/zsh' }), /Dock/);
  } finally { set(real); }
});

test('a zn that is a chain of relative links (global npm install) is followed without readlink -f and runs', skip, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-gui-chain-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'prefix', 'bin');
  const pkg = path.join(root, 'prefix', 'lib', 'node_modules', 'zn-gate', 'bin');
  const proj = path.join(root, 'proj');
  for (const d of [bin, pkg, proj]) fs.mkdirSync(d, { recursive: true });
  const marker = path.join(root, 'marker');
  fs.writeFileSync(path.join(pkg, 'cli.sh'), '#!/bin/sh\necho "$@" > ' + JSON.stringify(marker) + '\n', { mode: 0o755 });
  fs.symlinkSync('node_modules/zn-gate/bin/cli.sh', path.join(root, 'prefix', 'lib', 'mid'));
  fs.symlinkSync('../lib/mid', path.join(bin, 'zn'));
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  for (const sh of ['/bin/sh', '/usr/bin/sh']) if (fs.existsSync(sh)) { fs.symlinkSync(sh, path.join(bin, 'sh')); break; }
  const r = spawnSync('/bin/sh', ['-c', launcher.projectShCommand('codex', 'PreToolUse', { platform: 'darwin' })], { cwd: proj, env: { PATH: bin, HOME: root }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(marker, 'utf8').trim(), 'hook codex');
});
