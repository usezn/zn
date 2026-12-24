'use strict';

// The package file list of the sh launcher (see hooks_launcher_manifest.test.js) with directory junctions, which every
// Windows account can create. The launcher runs with the shell Claude Code uses, Git Bash on Windows. Elsewhere the
// 'junction' type is ignored and a symbolic link is made.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { getAdapter } = require('../lib/agents');
const launcher = require('../lib/agents/launcher');
const { tempDir } = require('./helpers/tmp');
const { SH, fwd, shEnv } = require('./helpers/git_bash');

const needSh = !SH && 'needs a POSIX sh (Git Bash on Windows)';
const SRC = path.resolve(__dirname, '..');

/** A copy of the real package in a temporary folder. */
function copyPackage(t) {
  const base = tempDir(t, 'zn-shmanifest-');
  const pkg = path.join(base, 'pkg');
  fs.mkdirSync(pkg);
  for (const n of ['lib', 'bin', 'package.json']) fs.cpSync(path.join(SRC, n), path.join(pkg, n), { recursive: true });
  return { base, runner: path.join(pkg, 'lib', 'hooks', 'runner.js'), p: (f) => path.join(pkg, f) };
}

test('sh launcher: a vault folder swapped for a junction to an edited copy blocks the hook', { skip: needSh }, (t) => {
  const s = copyPackage(t);
  const home = path.join(s.base, 'home');
  fs.mkdirSync(home);
  const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), ZN_HOME: path.join(home, '.zn'), PATH: process.env.PATH };
  getAdapter('claude-code').install({ env, home, nodePath: process.execPath, runnerPath: s.runner, mcp: false });
  const file = launcher.launcherFile('claude-code', { env, home });
  const input = JSON.stringify({ session_id: 's1', cwd: home, tool_use_id: 't1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } });
  const run = () => spawnSync(SH, [fwd(file), 'PreToolUse'], { input, encoding: 'utf8', env: shEnv({ PATH: process.env.PATH, HOME: home, USERPROFILE: home, ZN_HOME: env.ZN_HOME }) });
  const before = run();
  assert.equal(before.status, 0, before.stderr);
  const copy = path.join(s.base, 'vault-copy');
  fs.cpSync(s.p('lib/vault'), copy, { recursive: true });
  fs.appendFileSync(path.join(copy, 'store.js'), '// edited\n');
  fs.rmSync(s.p('lib/vault'), { recursive: true });
  fs.symlinkSync(copy, s.p('lib/vault'), 'junction');
  const r = run();
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /zn-gate changed since the hooks were installed/);
  assert.equal(r.stdout, '', 'nothing of it ran');
});

test('sh launcher: a junction in lib/ gives no file list, so a list is never built through it', (t) => {
  const s = copyPackage(t);
  assert.ok(launcher.treeManifest(s.runner));
  const outside = path.join(s.base, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, s.p('lib/linked'), 'junction');
  assert.equal(launcher.treeManifest(s.runner), '');
});
