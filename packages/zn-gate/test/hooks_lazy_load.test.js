'use strict';

// A hook is a new process on every tool call, so what it loads is what it
// waits for. A plain PreToolUse needs neither the scrubber engine nor the
// vault client, and the compile cache stays inside a private directory.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PKG = path.resolve(__dirname, '..');
const RUNNER = path.join(PKG, 'lib', 'hooks', 'runner.js');
const cc = require('../lib/compile-cache');

const created = [];
after(() => { for (const d of created) fs.rmSync(d, { recursive: true, force: true }); });
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-lazy-'));
  created.push(d);
  return d;
}

// Runs the hook code in a child with the same module graph as the hook and
// lists the zn modules it loaded.
function loadedModules(event) {
  const home = tmp();
  const script = [
    "const r = require(" + JSON.stringify(RUNNER) + ");",
    "const a = require(" + JSON.stringify(path.join(PKG, 'lib', 'agents')) + ").getAdapter('claude-code');",
    "r.handle(a, " + JSON.stringify(event) + ").then((res) => {",
    "  console.log(JSON.stringify({ d: res.decision && res.decision.decision, mods: Object.keys(require.cache) }));",
    '});',
  ].join('\n');
  const res = spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: path.join(home, '.zn') },
  });
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout.trim().split('\n').pop());
  return { decision: out.d, mods: out.mods.map((m) => path.relative(PKG, m).split(path.sep).join('/')) };
}

test('a plain PreToolUse does not load the scrubber, the vault client or the team policy', () => {
  const { decision, mods } = loadedModules({
    session_id: 's', cwd: os.tmpdir(), hook_event_name: 'PreToolUse', tool_name: 'Bash',
    tool_input: { command: 'npm test' }, tool_use_id: 't',
  });
  assert.equal(decision, 'allow');
  for (const m of mods) {
    assert.ok(!/^lib\/(scrub|vault|team)\//.test(m), 'loaded too early: ' + m);
  }
});

test('a PostToolUse still loads the scrubber engine', () => {
  const { mods } = loadedModules({
    session_id: 's', cwd: os.tmpdir(), hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't',
    tool_input: { command: 'ls' }, tool_response: { stdout: 'hello', stderr: '' },
  });
  assert.ok(mods.includes('lib/scrub/engine.js'));
});

// Run in a child: the test runner itself may already have a compile cache enabled.
function enableIn(home) {
  const code = 'const r = require(' + JSON.stringify(path.join(PKG, 'lib', 'compile-cache')) + ').enable(); console.log(JSON.stringify(r));';
  const env = { ...process.env, ZN_HOME: home };
  delete env.NODE_COMPILE_CACHE;
  const res = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout.trim());
}

test('the compile cache lives under ZN_HOME, closed to other users', { skip: process.platform === 'win32' }, () => {
  const home = path.join(tmp(), 'zhome');
  fs.mkdirSync(home, { mode: 0o700 });
  const dir = enableIn(home);
  if (dir === null) return; // Node older than 22.1: no compile cache, nothing to check
  // Compared as real paths: on macOS the temporary folder is under /var, a link to /private/var.
  assert.ok(fs.realpathSync(dir).startsWith(fs.realpathSync(home)), 'cache directory: ' + dir);
  for (const d of [home, path.join(home, 'cache'), path.join(home, 'cache', 'compile')]) {
    assert.equal(fs.statSync(d).mode & 0o077, 0, d + ' must be private');
  }
});

test('the compile cache is skipped when the directory is open to other users', { skip: process.platform === 'win32' }, () => {
  const home = path.join(tmp(), 'zhome');
  fs.mkdirSync(path.join(home, 'cache', 'compile'), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.join(home, 'cache', 'compile'), 0o777);
  assert.equal(cc.enable({ ZN_HOME: home }), null);
});

test('the compile cache is skipped when its directory is a link, or when turned off', { skip: process.platform === 'win32' }, () => {
  const base = tmp();
  const elsewhere = path.join(base, 'elsewhere');
  fs.mkdirSync(elsewhere, { mode: 0o700 });
  const home = path.join(base, 'zhome');
  fs.mkdirSync(path.join(home, 'cache'), { recursive: true, mode: 0o700 });
  fs.symlinkSync(elsewhere, path.join(home, 'cache', 'compile'));
  assert.equal(cc.enable({ ZN_HOME: home }), null);
  assert.equal(cc.enable({ ZN_HOME: path.join(base, 'other'), ZN_NO_COMPILE_CACHE: '1' }), null);
});

test('a hook gives the same answer with the compile cache on, off and warm', () => {
  const home = tmp();
  const ev = JSON.stringify({ session_id: 's', cwd: home, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat .env' }, tool_use_id: 't' });
  const run = (extra) => spawnSync(process.execPath, [RUNNER, 'claude-code'], {
    input: ev, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: path.join(home, '.zn'), ...extra },
  });
  const off = run({ ZN_NO_COMPILE_CACHE: '1' });
  const cold = run({});
  const warm = run({});
  assert.equal(cold.stdout, off.stdout);
  assert.equal(warm.stdout, off.stdout);
  assert.equal(warm.status, off.status);
});

// A project install starts the hook as `zn hook <agent>`, which is bin/cli.js. That call is dispatched before the modules of the other
// commands are loaded, so none of them is in the module graph of a hook call, and the hook still decides and enables the compile cache.
test('zn hook through bin/cli.js loads the runner and none of the other commands', () => {
  const home = tmp();
  const preload = path.join(home, 'record.js');
  const log = path.join(home, 'modules.json');
  fs.writeFileSync(preload, "process.on('exit', () => require('fs').writeFileSync(process.env.ZN_TEST_LOG, JSON.stringify(Object.keys(require.cache))));");
  const project = path.join(home, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'README.md'), '# demo\n');
  fs.writeFileSync(path.join(project, '.env'), 'FAKE_TOKEN=example-not-a-real-secret\n');
  const run = (file) => spawnSync(process.execPath, ["-r", preload, path.join(PKG, "bin", "cli.js"), "hook", "claude-code"], {
    encoding: "utf8",
    input: JSON.stringify({ session_id: "s", cwd: project, hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: file }, tool_use_id: "t" }),
    env: { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: path.join(home, ".zn"), ZN_TEST_LOG: log },
  });
  // The first call in a new home sets up its state (config check) and may load more: the recorded call is a later one, as on every tool call.
  run(path.join(project, 'README.md'));
  const allow = run(path.join(project, 'README.md'));
  assert.equal(allow.status, 0, allow.stderr);
  assert.equal(allow.stdout, '');
  const mods = JSON.parse(fs.readFileSync(log, 'utf8')).map((m) => path.relative(PKG, m).split(path.sep).join('/'));
  assert.ok(mods.includes('lib/hooks/runner.js'));
  for (const m of ['lib/mcp.js', 'lib/shield.js', 'lib/init.js', 'lib/audit/report.js', 'lib/scrub/patterns.js', 'lib/client.js', 'lib/evidence.js', 'lib/prune.js', 'lib/mcp-secrets.js']) {
    assert.ok(!mods.includes(m), 'loaded by the hook: ' + m);
  }
  if (typeof require('module').enableCompileCache === 'function') assert.ok(fs.existsSync(path.join(home, '.zn', 'cache', 'compile')));
  const deny = run(path.join(project, ".env"));
  assert.equal(deny.status, 0, deny.stderr);
  assert.equal(JSON.parse(deny.stdout).hookSpecificOutput.permissionDecision, "deny");
});

test('zn hook --help still prints the help', () => {
  const res = spawnSync(process.execPath, [path.join(PKG, "bin", "cli.js"), "hook", "--help"], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /USAGE:/);
});
