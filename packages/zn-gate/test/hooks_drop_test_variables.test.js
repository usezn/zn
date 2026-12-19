'use strict';
process.env.ZN_STATS = 'off';

// The switches of the tests of zn (ZN_TEST_*: fault injection, a forced fallback ...) change what a hook does. A variable of the agent's
// environment must therefore never reach the hook: every launcher removes them before it starts the hook, and a test that needs one sets
// it directly where it runs the code. A ZN_TEST_ variable set in the caller's environment is checked here against each launcher:
//  - the sh launcher (run by /bin/sh and by bash as sh),
//  - the static launcher (the Rust program: unit test in tools/hook-launcher, end-to-end test in hooks_static_launcher.test.js),
//  - the Windows command and the ZCode PowerShell script (read as text: the Windows CI runs them),
//  - the OpenCode plugin and the plugin launcher scripts/zn-launch.js (run with a stub runner / read as text).
// The Python package starts no hook: the hooks are installed and run by the Node.js package.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const launcher = require('../lib/agents/launcher');
const loaderEnv = require('../lib/loader-env');
const opencode = require('../lib/agents/opencode');
const { tempDir } = require('./helpers/tmp');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const BASH = ['/usr/bin/bash', '/bin/bash'].find((p) => fs.existsSync(p));
const posixSkip = process.platform === 'win32' ? 'needs a POSIX shell' : false;
const bashSkip = process.platform !== 'win32' && BASH ? false : 'needs bash on Linux or macOS';

// What the caller sets: the switches that exist (the fault injection, the ML-DSA switches), one in lower case, one with a bare prefix, and
// neighbours that are not switches (ZN_TESTING, ZN_STATS) and must stay.
const HOSTILE = {
  ZN_TEST_HOOK_FAULTS: '1', ZN_TEST_HOOK_FAULT: 'hang', ZN_TEST_DISABLE_MLDSA: '1', ZN_TEST_FORCE_OPENSSL: '1', ZN_TEST_RESPOND_THROW: '1',
  zn_test_lower_case: '1', ZN_TEST_: '1',
};
const KEPT = { ZN_TESTING: 'kept', ZN_STATS: 'off' };

// A stub runner: writes the names it got that start with ZN_TEST_ (any case) and the neighbours that must stay, and answers nothing.
const RUNNER = "const fs = require('fs');" +
  "const keys = Object.keys(process.env);" +
  "fs.writeFileSync(process.env.FIXTURE_SEEN, JSON.stringify({ test: keys.filter((k) => /^zn_test_/i.test(k)).sort(), kept: keys.filter((k) => k === 'ZN_TESTING' || k === 'ZN_STATS').sort() }));" +
  "if (process.env.ZN_HOOK_ACK) fs.writeFileSync(process.env.ZN_HOOK_ACK, 'ok');" +
  "process.stdout.write('{}\\n');\n";

function fixture(t) {
  const dir = tempDir(t, 'zn-test-vars-');
  const runner = path.join(dir, 'runner.js');
  fs.writeFileSync(runner, RUNNER);
  return { dir, runner, seen: path.join(dir, 'seen.json') };
}

const seenOf = (f) => JSON.parse(fs.readFileSync(f.seen, 'utf8'));
function assertDropped(f, label) {
  const s = seenOf(f);
  assert.deepEqual(s.test, [], label + ': a ZN_TEST_ variable reached the hook');
  assert.deepEqual(s.kept, ['ZN_STATS', 'ZN_TESTING'], label + ': the neighbours that are not switches are kept');
}

test('the list of variables dropped for the hook names the ZN_TEST_ prefix, in any case', () => {
  assert.ok(loaderEnv.HOOK_PREFIXES.includes('ZN_TEST_'));
  for (const n of Object.keys(HOSTILE)) assert.ok(loaderEnv.isHookDropVar(n), n);
  for (const n of Object.keys(KEPT)) assert.equal(loaderEnv.isHookDropVar(n), false, n);
});

for (const [label, pick] of [['/bin/sh', () => '/bin/sh'], ['bash started as sh', null]]) {
  test('sh launcher run by ' + label + ': ZN_TEST_ variables of the caller do not reach the hook', { skip: label === '/bin/sh' ? posixSkip : bashSkip }, (t) => {
    const f = fixture(t);
    const launcherFile = path.join(f.dir, 'zn-hook-claude-code.sh');
    fs.writeFileSync(launcherFile, launcher.unixScript('claude-code', process.execPath, f.runner, { manifest: '' }), { mode: 0o700 });
    let sh = '/bin/sh';
    if (!pick) {
      // bash started under the name sh runs in POSIX mode, as /bin/sh does where it is bash.
      const shDir = path.join(f.dir, 'shbin');
      fs.mkdirSync(shDir);
      fs.symlinkSync(BASH, path.join(shDir, 'sh'));
      sh = path.join(shDir, 'sh');
    }
    const env = { PATH: process.env.PATH, HOME: f.dir, TMPDIR: f.dir, FIXTURE_SEEN: f.seen, ...HOSTILE, ...KEPT };
    const r = spawnSync(sh, [launcherFile, 'PreToolUse'], { input: '{}', encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), '{}');
    assertDropped(f, label);
  });
}

test('sh launcher for Windows (Git Bash, the full scrub): ZN_TEST_ variables do not reach the hook either', { skip: posixSkip }, (t) => {
  const f = fixture(t);
  const launcherFile = path.join(f.dir, 'zn-hook-claude-code.sh');
  fs.writeFileSync(launcherFile, launcher.unixScript('claude-code', process.execPath, f.runner, { manifest: '', platform: 'win32' }), { mode: 0o700 });
  const env = { PATH: process.env.PATH, HOME: f.dir, TMPDIR: f.dir, FIXTURE_SEEN: f.seen, ...HOSTILE, ...KEPT };
  const r = spawnSync('/bin/sh', [launcherFile, 'PreToolUse'], { input: '{}', encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assertDropped(f, 'platform win32');
});

test('Windows command and ZCode PowerShell script: ZN_TEST_* is removed before Node.js starts (read as text)', () => {
  assert.ok(loaderEnv.psScrub().includes(loaderEnv.psTestScrub()), 'psScrub carries the ZN_TEST_ scrub');
  assert.match(loaderEnv.psTestScrub(), /-like 'ZN_TEST_\*'/);
  const dir = path.join(__dirname, 'does-not-exist');
  for (const [agent, event, opts] of [['claude-code', 'PreToolUse', {}], ['codex', 'PreToolUse', {}], ['cursor', 'preToolUse', {}], ['gemini', 'BeforeTool', {}],
    ['antigravity', 'PreToolUse', {}], ['zcode', 'PreToolUse', { deadlineS: 28 }]]) {
    const s = launcher.windowsScript(agent, event, '/example/node', path.join(dir, 'runner.js'), opts);
    assert.ok(s.includes(loaderEnv.psTestScrub()), agent + ': the ZN_TEST_ scrub is in the command');
    assert.ok(launcher.windowsScriptCommand(s).length < 8191, agent + ': still fits the command line');
  }
  const ps1 = fs.readFileSync(path.join(ROOT, 'plugins', 'zcode', 'scripts', 'zn-hook.ps1'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(ps1, /foreach \(\$n in @\(\$i\.EnvironmentVariables\.Keys\)\) \{ if \(\$n -like 'ZN_TEST_\*'\) \{ \[void\]\$i\.EnvironmentVariables\.Remove\(\$n\) \} \}/);
});

test('OpenCode plugin: ZN_TEST_ variables of OpenCode are not passed to the hook', async (t) => {
  const f = fixture(t);
  const plugin = path.join(f.dir, 'zn-gate.mjs');
  fs.writeFileSync(plugin, opencode.pluginSource({ scope: 'user', nodePath: process.execPath, runnerPath: f.runner }));
  // The stub runner reads its event and answers like the real one: nothing to change.
  fs.writeFileSync(f.runner, RUNNER.replace("process.stdout.write('{}\\n')", "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('{\"action\":\"none\"}'))"));
  const saved = {};
  const set = { ...HOSTILE, ...KEPT, FIXTURE_SEEN: f.seen };
  for (const k of Object.keys(set)) { saved[k] = process.env[k]; process.env[k] = set[k]; }
  t.after(() => { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  const mod = await import(pathToFileURL(plugin).href);
  const hooks = await mod.ZnGate({ directory: f.dir });
  await hooks['tool.execute.before']({ tool: 'bash', sessionID: 's' }, { args: { command: 'ls' } });
  assertDropped(f, 'OpenCode plugin');
});

test('plugin launcher scripts/zn-launch.js removes ZN_TEST_ variables from its own environment before it runs the hook', () => {
  const text = fs.readFileSync(path.join(ROOT, 'plugins', 'zn-gate', 'scripts', 'zn-launch.js'), 'utf8');
  const at = text.indexOf('/^ZN_TEST_/i.test(k)) delete process.env[k]');
  assert.ok(at > 0, 'zn-launch.js deletes the ZN_TEST_ variables');
  // Before anything is loaded from the verified set, so the runner never reads one.
  assert.ok(at < text.indexOf("makeLoader(res.dir, res.files).load('lib/hooks/runner.js')"));
});

// The project hook guard starts the `zn` on the PATH: the sh -c form (with line breaks) and the split-on-spaces form (Antigravity).
function projectFixture(t, hostile = HOSTILE) {
  const root = fs.realpathSync(tempDir(t, 'zn-test-vars-guard-'));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const seen = path.join(root, 'seen.json');
  const sh = ['/bin/sh', '/usr/bin/sh'].find((p) => fs.existsSync(p));
  fs.symlinkSync(sh, path.join(bin, 'sh'));
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  const code = "const k = Object.keys(process.env);require('fs').writeFileSync(" + JSON.stringify(seen) + ", JSON.stringify({ test: k.filter((x) => /^zn_test_/i.test(x)).sort(), kept: k.filter((x) => x === 'ZN_TESTING' || x === 'ZN_STATS').sort() }))";
  fs.writeFileSync(path.join(bin, 'zn'), '#!' + sh + '\nexec ' + JSON.stringify(path.join(bin, 'node')) + ' -e ' + JSON.stringify(code) + '\n', { mode: 0o755 });
  return { bin, seen, env: { PATH: bin + ':/usr/bin:/bin', ...hostile, ...KEPT } };
}

for (const [label, hostile, run] of [
  ['sh -c form', HOSTILE, (f) => {
    const cmd = require('../lib/agents/launcher').projectShCommand('claude-code', 'PreToolUse');
    const script = cmd.slice(6).replace(/^'|'$/g, '').replace(/'\\''/g, "'");
    return spawnSync(path.join(f.bin, 'sh'), ['-c', script], { input: '{}', encoding: 'utf8', env: f.env, cwd: '/' });
  }],
  // A form with no space cannot hold a loop, so it unsets the names the code reads (TEST_NAMES).
  ['split-on-spaces form (Antigravity)', Object.fromEntries(loaderEnv.TEST_NAMES.map((n) => [n, '1'])), (f) => {
    const parts = require('../lib/agents/launcher').projectShCommand('antigravity').split(' ');
    return spawnSync(path.join(f.bin, parts[0]), parts.slice(1), { input: '{}', encoding: 'utf8', env: f.env, cwd: '/' });
  }],
]) {
  test('project guard, ' + label + ': ZN_TEST_ variables of the caller do not reach zn', { skip: posixSkip }, (t) => {
    const f = projectFixture(t, hostile);
    const r = run(f);
    assert.equal(r.status, 0, r.stderr);
    assertDropped(f, 'project guard ' + label);
  });
}

test('the ZN_TEST_ names that the code of zn reads are all on the list the space-free project guard unsets', () => {
  const found = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|cjs|mjs)$/.test(e.name)) for (const m of fs.readFileSync(p, 'utf8').matchAll(/ZN_TEST_[A-Z0-9_]*[A-Z0-9]/g)) found.add(m[0]);
    }
  };
  for (const d of [path.join(ROOT, 'packages', 'zn-gate', 'lib'), path.join(ROOT, 'packages', 'zn-gate', 'bin'), path.join(ROOT, 'plugins', 'zn-gate', 'scripts')]) walk(d);
  for (const n of found) assert.ok(loaderEnv.TEST_NAMES.includes(n), n + ' is read by the code of zn: add it to TEST_NAMES in lib/loader-env.js');
  for (const n of loaderEnv.TEST_NAMES) assert.ok(found.has(n), n + ' is on TEST_NAMES but no code reads it: remove it');
});
