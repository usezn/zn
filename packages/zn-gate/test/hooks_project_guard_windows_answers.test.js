'use strict';
process.env.ZN_STATS = 'off';

// The PowerShell hooks run by real Windows PowerShell. For the project guard: what it answers when zn cannot start or fails, which zn.cmd
// it will not start, and what the environment of that zn.cmd no longer holds. The Windows twin of the answer and PATH cases
// of hooks_project_guard_agents.test.js and hooks_project_guard_loader_env.test.js, which run the sh guard. zn.cmd and
// node.cmd are stand-ins that only write a marker file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const launcher = require('../lib/agents/launcher');

const win = process.platform === 'win32';
const skip = win ? false : 'Windows PowerShell behavior: runs on Windows only';
const sys32 = win ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '';

function stubs(dir, body) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'zn.cmd'), ['@echo off', ...body, ''].join('\r\n'));
  fs.writeFileSync(path.join(dir, 'node.cmd'), '@echo off\r\nexit /b 0\r\n');
}

function runGuard(agent, event, cwd, pathEntries, extraEnv = {}) {
  const script = launcher.projectWindowsScript(agent, event);
  const ps = path.join(sys32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return spawnSync(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    cwd, input: '{}', encoding: 'utf8', timeout: 60000,
    env: { ...process.env, ...extraEnv, PATH: [...pathEntries, sys32, path.join(sys32, 'WindowsPowerShell', 'v1.0')].join(';') },
  });
}

function fixture(t) {
  const project = tempDir(t, 'zn-winanswer-proj-');
  const safe = tempDir(t, 'zn-winanswer-safe-');
  return { project, safe, bin: path.join(safe, 'bin'), marker: path.join(safe, 'marker.txt') };
}

// Each blocking event answers in its agent's own form: exit 2 with the reason on stderr, or the deny JSON with exit 0.
const BLOCKING = [
  ['claude-code', 'PreToolUse', 2, 'stderr', /zn: /],
  ['codex', 'PreToolUse', 2, 'stderr', /zn: /],
  ['cursor', 'preToolUse', 0, 'stdout', /"permission":"deny"/],
  ['gemini', 'BeforeTool', 0, 'stdout', /"decision":"deny"/],
  ['copilot', 'preToolUse', 0, 'stdout', /"permissionDecision":"deny"/],
  ['antigravity', undefined, 0, 'stdout', /"decision":"deny"/],
];

function assertBlock([agent, , status, stream, text], r) {
  assert.equal(r.status, status, agent + ': ' + r.stdout + r.stderr);
  assert.match(r[stream].trim(), text, agent);
}

for (const row of BLOCKING) {
  const [agent, event] = row;
  test('Windows guard, ' + agent + ': no zn.cmd on the PATH is answered with a block', { skip }, (t) => {
    const f = fixture(t);
    fs.mkdirSync(f.bin);
    assertBlock(row, runGuard(agent, event, f.project, [f.bin]));
  });

  test('Windows guard, ' + agent + ': a zn.cmd that starts and fails is answered with a block', { skip }, (t) => {
    for (const code of [1, 127]) {
      const f = fixture(t);
      stubs(f.bin, ['echo ran>>"' + f.marker + '"', 'exit /b ' + code]);
      assertBlock(row, runGuard(agent, event, f.project, [f.bin]));
      assert.ok(fs.existsSync(f.marker), agent + ': zn.cmd was started (exit ' + code + ')');
    }
  });
}

test('Windows guard: an event that cannot block only warns when zn is missing', { skip }, (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.bin);
  const r = runGuard('claude-code', 'PostToolUse', f.project, [f.bin]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"systemMessage":"zn is NOT protecting this session/);
});

test('Windows guard: a zn.cmd reached only through a relative PATH entry is not run', { skip }, (t) => {
  const f = fixture(t);
  stubs(f.bin, ['echo ran>>"' + f.marker + '"', 'exit /b 0']);
  const relative = path.relative(f.project, f.bin);
  assert.ok(!path.isAbsolute(relative), 'the two temporary folders are on the same drive');
  const r = runGuard('claude-code', 'PreToolUse', f.project, [relative]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(f.marker));
});

test('Windows guard: NODE_OPTIONS and NODE_PATH do not reach zn.cmd, and zn.cmd still runs', { skip }, (t) => {
  const f = fixture(t);
  stubs(f.bin, ['echo [%NODE_OPTIONS%][%NODE_PATH%]>>"' + f.marker + '"', 'exit /b 0']);
  const r = runGuard('claude-code', 'PreToolUse', f.project, [f.bin], { NODE_OPTIONS: '--no-warnings', NODE_PATH: 'C:\\example\\modules' });
  assert.equal(r.status, 0, r.stderr);
  // In a batch file a variable that is not set expands to nothing.
  assert.equal(fs.readFileSync(f.marker, 'utf8').trim(), '[][]');
});

test('Windows hook launcher: the runner recorded at install time runs, and an edited one is blocked', { skip }, (t) => {
  const dir = tempDir(t, 'zn-winlauncher-');
  const runner = path.join(dir, 'runner.js');
  fs.writeFileSync(runner, "require('fs').writeFileSync(process.env.ZN_HOOK_ACK, 'ok'); process.stdout.write('REAL_RUNNER'); process.exit(0);\n");
  const script = launcher.windowsScript('claude-code', 'PreToolUse', process.execPath, runner);
  const ps = path.join(sys32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const run = () => spawnSync(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { cwd: dir, input: '{}', encoding: 'utf8', timeout: 60000 });
  const intact = run();
  assert.equal(intact.status, 0, intact.stderr);
  assert.equal(intact.stdout.trim(), 'REAL_RUNNER');
  fs.appendFileSync(runner, '// edited\n');
  const edited = run();
  assert.equal(edited.status, 2, edited.stdout + edited.stderr);
  assert.ok(!edited.stdout.includes('REAL_RUNNER'));
});
