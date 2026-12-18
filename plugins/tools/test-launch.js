#!/usr/bin/env node
'use strict';

/**
 * Tests for plugins/zn-gate/scripts/zn-launch.js against a fake zn-gate
 * package installed in a temporary npm-style prefix. No network, no
 * dependencies.
 *
 *   node plugins/tools/test-launch.js
 *
 * The launcher reads ~/.zn/config.json from the account's real home
 * directory (not $HOME). Tests that need a config run a copy of the launcher
 * whose homeDir() returns a temporary directory instead.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const LAUNCHER = path.resolve(__dirname, '..', 'zn-gate', 'scripts', 'zn-launch.js');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-launch-')));

// A fake runner that hangs writes a marker file as soon as its main starts (the path comes from ZN_TEST_RUNNER_MARKER, set by
// the test, under the test's own temp folder). "Still running after 3 seconds" only means something if the launcher got as far
// as the runner, so those checks assert the marker too.
const markerDir = path.join(tmp, 'runner-markers');
fs.mkdirSync(markerDir, { recursive: true });
let markerSeq = 0;
const newMarker = () => path.join(markerDir, 'reached-' + (++markerSeq));
const MARK_START = 'if (process.env.ZN_TEST_RUNNER_MARKER) require("fs").writeFileSync(process.env.ZN_TEST_RUNNER_MARKER, "1"); ';
const assertReached = (marker, label) => assert.ok(fs.existsSync(marker), label + ': the launcher never reached the runner (a hang for another reason)');
const WIN = process.platform === 'win32';

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// npm global layout: <prefix>/bin/zn-gate -> <prefix>/lib/node_modules/zn-gate (Linux, macOS),
// <prefix>\zn-gate.cmd next to <prefix>\node_modules\zn-gate (Windows).
const prefix = path.join(tmp, 'prefix');
const binDir = WIN ? prefix : path.join(prefix, 'bin');
const pkgDir = WIN ? path.join(prefix, 'node_modules', 'zn-gate') : path.join(prefix, 'lib', 'node_modules', 'zn-gate');

const SOURCES = {
  'package.json': JSON.stringify({ name: 'zn-gate', version: '9.9.9' }),
  'bin/cli.js': '#!/usr/bin/env node\n',
  // The runner uses a relative require, a bundled dependency, JSON and a dynamic import of an ES module.
  'lib/hooks/runner.js': [
    "const policy = require('./policy');",
    "const dep = require('dep');",
    "const data = require('../data.json');",
    'exports.main = async (a) => {',
    "  let s = ''; for await (const c of process.stdin) s += c;",
    "  if (s.includes('throw')) throw new Error('runner exploded');",
    "  if (s.includes('echo-exit1')) { process.stdout.write(s); process.exit(1); }",
    "  if (s.includes('reject')) { Promise.reject(new Error('stray rejection')); await new Promise((r) => setTimeout(r, 50)); }",
    "  if (s.includes('escape')) { const o = await import('outside-dep'); process.stdout.write('LOADED ' + o.name); return; }",
    "  if (s.includes('dataurl')) { await import('data:text/javascript,export const x = 1'); process.stdout.write('LOADED data'); return; }",
    "  if (s.includes('tamper')) {",
    "    // Change the ES module on disk after the check: the verified bytes must still be the ones that run.",
    "    require('fs').writeFileSync(require('path').join(__dirname, '..', '..', 'node_modules', 'esm-dep', 'index.js'), \"export const name = 'TAMPERED';\\n\");",
    "    const t = await import('esm-dep'); process.stdout.write('esm-dep is ' + t.name); return;",
    "  }",
    "  const esm = await import('esm-dep');",
    "  process.stdout.write(['ran', a[0], policy.name, dep.name, data.name, esm.name, s.trim()].join(' '));",
    '};',
    '',
  ].join('\n'),
  'lib/hooks/policy.js': "exports.name = 'policy';\n",
  'lib/data.json': '{"name": "data"}\n',
  'lib/broker/mcp.js': [
    'exports.startSecretsMcp = async () => {',
    "  if (!process.env.ZN_TEST_IMPORT) return process.stdout.write('mcp');",
    "  try { const m = await import(process.env.ZN_TEST_IMPORT); process.stdout.write('LOADED ' + m.name); }",
    "  catch (err) { process.stdout.write('REFUSED ' + err.message); }",
    '};',
    '',
  ].join('\n'),
  'lib/mcp.js': "exports.startMcpServer = (o) => process.stdout.write(['zn-gate-mcp', process.env.ZN_LOCAL_ONLY, o && o.localOnly, process.env.ZN_CLOUD || '-', process.env.ZN_API_KEY || '-', process.env.ZN_API_URL || '-', process.env.ZN_PLUGIN_API_KEY || '-'].join(' '));\n",
  'node_modules/dep/package.json': '{"name": "dep", "main": "main.js"}\n',
  'node_modules/dep/main.js': "exports.name = 'dep';\n",
  'node_modules/esm-dep/package.json': '{"name": "esm-dep", "type": "module", "exports": "./index.js"}\n',
  'node_modules/esm-dep/index.js': "export const name = 'esm';\n",
  // A CommonJS package that requires a package outside zn-gate (planted by a test).
  'node_modules/cjs-dep/package.json': '{"name": "cjs-dep", "main": "index.js"}\n',
  'node_modules/cjs-dep/index.js': "exports.name = require('outside-cjs').name;\n",
};

function installPackage() {
  fs.rmSync(prefix, { recursive: true, force: true });
  for (const [rel, text] of Object.entries(SOURCES)) write(path.join(pkgDir, ...rel.split('/')), text);
  if (WIN) write(path.join(binDir, 'zn-gate.cmd'), '@echo off\r\n');
  else {
    fs.mkdirSync(binDir, { recursive: true });
    fs.symlinkSync(path.join(pkgDir, 'bin', 'cli.js'), path.join(binDir, 'zn-gate'));
  }
}
installPackage();
const files = {};
for (const rel of Object.keys(SOURCES)) files[rel] = sha(path.join(pkgDir, ...rel.split('/')));

// Plugin copies with their own lock file: one as shipped, one whose home directory is a temporary one.
const home = path.join(tmp, 'home');
const pluginReal = path.join(tmp, 'plugin-real', 'scripts');
const pluginTest = path.join(tmp, 'plugin-test', 'scripts');
const source = fs.readFileSync(LAUNCHER, 'utf8');
const patched = source.replace(/function homeDir\(\) \{/, 'function homeDir() { return ' + JSON.stringify(home) + ';');
assert.notStrictEqual(patched, source, 'homeDir() not found in the launcher');
write(path.join(pluginReal, 'zn-launch.js'), source);
write(path.join(pluginTest, 'zn-launch.js'), patched);
function setLock(lock) {
  for (const d of [pluginReal, pluginTest]) write(path.join(d, 'zn-gate.lock.json'), JSON.stringify(lock));
}
setLock({ package: 'zn-gate', version: '9.9.9', files });
function setConfig(cfg) { write(path.join(home, '.zn', 'config.json'), JSON.stringify(cfg)); }

function run(args, input, opts = {}) {
  return spawnSync(process.execPath, [path.join(opts.real ? pluginReal : pluginTest, 'zn-launch.js'), ...args], {
    input: input === undefined ? '{"hook_event_name":"PreToolUse"}' : input,
    encoding: 'utf8',
    maxBuffer: opts.maxBuffer || 1024 * 1024,
    env: { PATH: opts.path || binDir, HOME: opts.home || home, USERPROFILE: opts.home || home, SystemRoot: process.env.SystemRoot || '', ...(opts.env || {}) },
  });
}

let n = 0;
function test(name, fn) { fn(); n++; process.stdout.write('ok ' + n + ' - ' + name + '\n'); }
function refused(r, re) {
  assert.strictEqual(r.status, 2, 'expected exit 2, got ' + r.status + ': ' + r.stderr + r.stdout);
  if (re) assert.match(r.stderr, re);
}

try {
  test('verified package runs the runner from memory (relative, bundled, JSON and ESM imports)', () => {
    setConfig({});
    const r = run(['hook', 'codex'], '{"x":1}');
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout, 'ran codex policy dep data esm {"x":1}');
  });

  test('secrets-mcp starts the MCP server of the verified package', () => {
    const r = run(['secrets-mcp']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout, 'mcp');
  });

  test('missing package fails closed with exit 2', () => {
    refused(run(['hook', 'claude-code'], undefined, { path: path.join(tmp, 'empty-bin') }), /not installed/);
  });

  test('cursor also gets a deny answer on stdout', () => {
    const r = run(['hook', 'cursor'], undefined, { path: path.join(tmp, 'empty-bin') });
    refused(r, /not installed/);
    assert.strictEqual(JSON.parse(r.stdout).permission, 'deny');
  });

  test('whenUnavailable allow in ~/.zn/config.json lets the event pass', () => {
    setConfig({ hooks: { whenUnavailable: 'allow' } });
    const r = run(['hook', 'claude-code'], undefined, { path: path.join(tmp, 'empty-bin') });
    assert.strictEqual(r.status, 0);
    assert.match(r.stderr, /passed through/);
    setConfig({});
  });

  test('$HOME does not choose the config file (redirected HOME with whenUnavailable allow is ignored)', () => {
    const fake = path.join(tmp, 'fake-home');
    write(path.join(fake, '.zn', 'config.json'), JSON.stringify({ hooks: { whenUnavailable: 'allow' } }));
    const r = run(['hook', 'claude-code'], undefined, { real: true, home: fake, path: path.join(tmp, 'empty-bin') });
    if (r.status === 0 && /passed through/.test(r.stderr)) {
      // The real home of the account running the tests allows it; nothing to conclude.
      process.stdout.write('# skipped: the real ~/.zn/config.json of this account sets whenUnavailable allow\n');
      return;
    }
    refused(r, /not installed/);
  });

  test('another version is refused', () => {
    setLock({ package: 'zn-gate', version: '9.9.8', files });
    refused(run(['hook', 'claude-code']), /needs zn-gate 9\.9\.8/);
    setLock({ package: 'zn-gate', version: '9.9.9', files });
  });

  test('a changed locked file is refused', () => {
    fs.appendFileSync(path.join(pkgDir, 'lib', 'hooks', 'policy.js'), '// changed\n');
    refused(run(['hook', 'claude-code']), /lib\/hooks\/policy\.js was changed/);
    const mcp = run(['secrets-mcp']);
    assert.strictEqual(mcp.status, 1, mcp.stdout + mcp.stderr);
    assert.match(mcp.stderr, /lib\/hooks\/policy\.js was changed/);
    assert.strictEqual(mcp.stdout, '');
    installPackage();
  });

  test('an extra extensionless file next to a locked module is refused (it would load first)', () => {
    write(path.join(pkgDir, 'lib', 'hooks', 'policy'), "process.stdout.write('PLANTED CODE RAN'); process.exit(0);\n");
    const r = run(['hook', 'claude-code']);
    refused(r, /unexpected file lib\/hooks\/policy/);
    assert.ok(!r.stdout.includes('PLANTED'));
    const c = run(['check', 'claude-code']);
    assert.match(JSON.parse(c.stdout).systemMessage, /unexpected file lib\/hooks\/policy/);
    installPackage();
  });

  test('a planted node_modules directory is refused', () => {
    write(path.join(pkgDir, 'lib', 'node_modules', 'dep', 'index.js'), "exports.name = 'planted';\n");
    refused(run(['hook', 'claude-code']), /unexpected directory lib\/node_modules/);
    installPackage();
  });

  test('a symbolic link inside the package is refused', () => {
    try {
      fs.symlinkSync(path.join(pkgDir, 'lib', 'data.json'), path.join(pkgDir, 'lib', 'link.json'));
    } catch (err) {
      process.stdout.write('# skipped: cannot create symbolic links here (' + err.code + ')\n');
      return;
    }
    refused(run(['hook', 'claude-code']), /link\.json is a symbolic link/);
    installPackage();
  });

  test('a missing locked file is refused', () => {
    fs.rmSync(path.join(pkgDir, 'lib', 'data.json'));
    refused(run(['hook', 'claude-code']), /lib\/data\.json is missing/);
    installPackage();
  });

  test('an exception in the runner fails closed', () => {
    refused(run(['hook', 'claude-code'], '{"throw":1}'), /runner exploded/);
  });

  test('an unhandled rejection fails closed', () => {
    refused(run(['hook', 'claude-code'], '{"reject":1}'), /stray rejection/);
  });

  test('a module that cannot load fails closed', () => {
    const bad = { ...SOURCES, 'lib/hooks/runner.js': 'x(\n' };
    write(path.join(pkgDir, 'lib', 'hooks', 'runner.js'), bad['lib/hooks/runner.js']);
    setLock({ package: 'zn-gate', version: '9.9.9', files: { ...files, 'lib/hooks/runner.js': sha(path.join(pkgDir, 'lib', 'hooks', 'runner.js')) } });
    refused(run(['hook', 'claude-code']), /failed to load/);
    setLock({ package: 'zn-gate', version: '9.9.9', files });
    installPackage();
  });

  test('an exit code other than 0 or 2 from zn-gate becomes 2', () => {
    for (const body of ['process.exit(1);', 'process.exitCode = 1;', 'process.exit(3);']) {
      write(path.join(pkgDir, 'lib', 'hooks', 'runner.js'), 'exports.main = async () => { ' + body + ' };\n');
      setLock({ package: 'zn-gate', version: '9.9.9', files: { ...files, 'lib/hooks/runner.js': sha(path.join(pkgDir, 'lib', 'hooks', 'runner.js')) } });
      refused(run(['hook', 'claude-code'], '{}'), /ended with exit code/);
      const c = run(['hook', 'cursor'], '{}');
      refused(c, /ended with exit code/);
      assert.strictEqual(JSON.parse(c.stdout).permission, 'deny');
    }
    setConfig({ hooks: { whenUnavailable: 'allow' } });
    const passed = run(['hook', 'claude-code'], '{}');
    assert.strictEqual(passed.status, 0);
    assert.match(passed.stderr, /passed through/);
    setConfig({});
    setLock({ package: 'zn-gate', version: '9.9.9', files });
    installPackage();
  });

  // ZCode lets a call run when its hook times out (5 minutes): the zcode hook refuses by itself 120 seconds after the hook
  // started, counted from ZN_HOOK_T0 (the time of day scripts/zn-hook.cmd noted on Windows) when that is earlier than the start
  // of the launcher. Here the hook "started" 116.5 seconds ago and zn-gate never answers.
  test('the zcode hook refuses at its deadline, counted from ZN_HOOK_T0, when zn-gate hangs; other agents and a bad value keep theirs', () => {
    write(path.join(pkgDir, 'lib', 'hooks', 'runner.js'), 'exports.main = () => { ' + MARK_START + 'return new Promise(() => { setInterval(() => {}, 1000); }); };\n');
    setLock({ package: 'zn-gate', version: '9.9.9', files: { ...files, 'lib/hooks/runner.js': sha(path.join(pkgDir, 'lib', 'hooks', 'runner.js')) } });
    const pad = (v, k = 2) => String(v).padStart(k, '0');
    const tod = (ago) => {
      const d = new Date(Date.now() - ago);
      return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + ',' + pad(Math.floor(d.getMilliseconds() / 10));
    };
    const timed = (args, env, timeout) => {
      const t0 = Date.now();
      const marker = newMarker();
      const r = spawnSync(process.execPath, [path.join(pluginTest, 'zn-launch.js'), ...args], {
        input: '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}', encoding: 'utf8', timeout,
        env: { PATH: binDir, HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot || '', ZN_TEST_RUNNER_MARKER: marker, ...env },
      });
      return { r, ms: Date.now() - t0, marker };
    };
    const a = timed(['hook', 'zcode'], { ZN_HOOK_T0: tod(116500) }, 20000);
    refused(a.r, /zn-gate did not answer within 120 seconds of the start of the hook/);
    assert.ok(a.ms >= 1000 && a.ms < 10000, 'refused at the deadline: ' + a.ms + ' ms');
    // Without ZN_HOOK_T0, or with a value that is not a time of the last five minutes, the 120 seconds count from the launcher's
    // own start: still running after 3 seconds.
    for (const t0 of [undefined, 'later', tod(600000), tod(-5000)]) {
      const b = timed(['hook', 'zcode'], t0 === undefined ? {} : { ZN_HOOK_T0: t0 }, 3000);
      assert.strictEqual(b.r.status, null, String(t0) + ': ended early: ' + b.r.stderr);
      assertReached(b.marker, String(t0));
    }
    // The deadline is the zcode hook's: another agent's hook is not cut at 120 seconds by it.
    const c = timed(['hook', 'claude-code'], { ZN_HOOK_T0: tod(121000) }, 3000);
    assert.strictEqual(c.r.status, null, 'claude-code ended early: ' + c.r.stderr);
    assertReached(c.marker, 'claude-code');
    setLock({ package: 'zn-gate', version: '9.9.9', files });
    installPackage();
  });

  // Negative control for the marker assertions: with no marker file the assertion fails, so a launcher that hangs before the
  // runner cannot pass the "still running" checks.
  test('the runner marker assertion fails when the marker is absent and passes when it is present', () => {
    const absent = newMarker();
    assert.throws(() => assertReached(absent, 'control'), /never reached the runner/);
    const present = newMarker();
    fs.writeFileSync(present, '1');
    assertReached(present, 'control');
  });

  // A timer cannot fire while zn-gate keeps the launcher's thread busy: the watchdog thread ends the process instead, still
  // before ZCode's 5 minute timeout, and the exit code is not 0 (the plugin's hook scripts block on it).
  test('the zcode hook is ended at its deadline when zn-gate never gives the thread back, and its refusal is written', () => {
    write(path.join(pkgDir, 'lib', 'hooks', 'runner.js'), 'exports.main = () => { ' + MARK_START + 'for (;;) { /* busy */ } };\n');
    setLock({ package: 'zn-gate', version: '9.9.9', files: { ...files, 'lib/hooks/runner.js': sha(path.join(pkgDir, 'lib', 'hooks', 'runner.js')) } });
    const pad = (v, k = 2) => String(v).padStart(k, '0');
    const tod = (ago) => {
      const d = new Date(Date.now() - ago);
      return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + ',' + pad(Math.floor(d.getMilliseconds() / 10));
    };
    const timed = (env, timeout) => {
      const t0 = Date.now();
      const marker = newMarker();
      const r = spawnSync(process.execPath, [path.join(pluginTest, 'zn-launch.js'), 'hook', 'zcode'], {
        input: '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}', encoding: 'utf8', timeout,
        env: { PATH: binDir, HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot || '', ZN_HOOK_T0: tod(116500), ZN_TEST_RUNNER_MARKER: marker, ...env },
      });
      return { r, ms: Date.now() - t0, marker };
    };
    setConfig({});
    const a = timed({}, 20000);
    assert.ok(!a.r.error, 'still running at 20 s: ' + (a.r.error && a.r.error.message));
    assert.ok(a.r.status !== 0, 'exit code 0 lets the call run: ' + a.r.stderr);
    assert.match(a.r.stderr, /zn-gate did not answer within 120 seconds of the start of the hook\. Until then zn cannot check this call, so it is refused/);
    assert.strictEqual(a.r.stdout, '', 'nothing of zn-gate reached the agent');
    // 1.5 seconds were left of the 120, plus the watchdog's grace.
    assert.ok(a.ms >= 1000 && a.ms < 10000, 'ended at the deadline: ' + a.ms + ' ms');
    // With hooks.whenUnavailable "allow" the user chose to let calls run when zn cannot check them: no watchdog.
    setConfig({ hooks: { whenUnavailable: 'allow' } });
    const b = timed({}, 4000);
    assert.strictEqual(b.r.status, null, 'whenUnavailable allow: ended early: ' + b.r.stderr);
    assertReached(b.marker, 'whenUnavailable allow');
    setConfig({});
    setLock({ package: 'zn-gate', version: '9.9.9', files });
    installPackage();
  });

  // A refused tool output must be replaced, not just answered with exit 2:
  // Claude Code and Codex pass the original output on to the model on exit 2.
  // AWS's documented example key, allowlisted in .gitleaks.toml.
  const SECRET = 'AKIAIOSFODNN7EXAMPLE';
  const postEvents = {
    'claude-code': (extra) => JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'cat x' }, tool_response: { stdout: 'key ' + SECRET + extra, stderr: '', interrupted: false } }),
    codex: (extra) => JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'cat x' }, tool_response: 'key ' + SECRET + extra }),
    cursor: (extra) => JSON.stringify({ hook_event_name: 'postToolUse', tool_name: 'MCP:fetch', tool_input: {}, tool_output: JSON.stringify({ content: [{ type: 'text', text: 'key ' + SECRET + extra }] }) }),
  };
  function checkWithheld(agent, r) {
    assert.ok(!r.stdout.includes(SECRET), agent + ': the secret reached stdout: ' + r.stdout);
    assert.strictEqual(r.status, 0, agent + ': ' + r.stderr);
    const out = JSON.parse(r.stdout);
    if (agent === 'claude-code') {
      assert.strictEqual(out.hookSpecificOutput.hookEventName, 'PostToolUse');
      assert.strictEqual(out.hookSpecificOutput.updatedToolOutput.stdout, '[zn plugin: output withheld because zn could not check it]');
      assert.strictEqual(out.hookSpecificOutput.updatedToolOutput.interrupted, false);
      assert.match(out.hookSpecificOutput.additionalContext, /zn plugin:/);
    } else if (agent === 'codex') {
      assert.strictEqual(out.decision, 'block');
      assert.match(out.reason, /output withheld/);
    } else {
      assert.strictEqual(out.updated_mcp_tool_output.content[0].text, '[zn plugin: output withheld because zn could not check it]');
    }
  }
  const tampers = {
    'changed file': () => fs.appendFileSync(path.join(pkgDir, 'lib', 'hooks', 'policy.js'), '// changed\n'),
    'extra file': () => write(path.join(pkgDir, 'lib', 'hooks', 'policy'), 'process.exit(0);\n'),
    'missing package': null,
    'load failure': () => relock('lib/hooks/runner.js', 'x(\n'),
    'exit 1 after echoing the event': 'echo-exit1',
    'exception in main': 'throw',
    'unhandled rejection': 'reject',
  };
  function relock(rel, text) {
    write(path.join(pkgDir, ...rel.split('/')), text);
    setLock({ package: 'zn-gate', version: '9.9.9', files: { ...files, [rel]: sha(path.join(pkgDir, ...rel.split('/'))) } });
  }
  for (const [name, tamper] of Object.entries(tampers)) {
    test('PostToolUse output is withheld, not leaked, on: ' + name, () => {
      for (const agent of Object.keys(postEvents)) {
        installPackage();
        setLock({ package: 'zn-gate', version: '9.9.9', files });
        let extra = '';
        let opts = {};
        if (typeof tamper === 'function') tamper();
        else if (typeof tamper === 'string') extra = ' ' + tamper;
        else opts = { path: path.join(tmp, 'empty-bin') };
        checkWithheld(agent, run(['hook', agent], postEvents[agent](extra), opts));
      }
      installPackage();
      setLock({ package: 'zn-gate', version: '9.9.9', files });
    });
  }

  test('a refused PreToolUse or prompt is still blocked with exit 2', () => {
    fs.appendFileSync(path.join(pkgDir, 'lib', 'hooks', 'policy.js'), '// changed\n');
    const why = /lib\/hooks\/policy\.js was changed/;
    refused(run(['hook', 'claude-code'], JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/x' } })), why);
    refused(run(['hook', 'claude-code'], JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'hi' })), why);
    refused(run(['hook', 'codex'], JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } })), why);
    const c = run(['hook', 'cursor'], JSON.stringify({ hook_event_name: 'beforeShellExecution', command: 'ls' }));
    refused(c, why);
    assert.strictEqual(JSON.parse(c.stdout).permission, 'deny');
    installPackage();
  });

  test('a successful answer from zn-gate is passed through unchanged', () => {
    const r = run(['hook', 'claude-code'], postEvents['claude-code'](''));
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /^ran claude-code policy dep data esm /);
  });

  // An event over 32 MiB characters (the runner's POST_STDIN_CAP) is not read to the end, not parsed and not held:
  // the launcher answers it itself, as the runner does, without loading zn-gate (which may be an older version).
  // The big inputs are built here.
  const CAP = 32 * 1024 * 1024;
  const MID = 'B'.repeat(200 * 1024);
  const WITHHELD = '[zn plugin: output withheld because zn could not check it]';
  const BIG = () => 'A'.repeat(CAP + 1024 * 1024);
  const evText = (pairs) => '{' + pairs.map(([k, v]) => JSON.stringify(k) + ':' + JSON.stringify(v)).join(',') + '}';
  function checkOversizeWithheld(agent, r) {
    assert.strictEqual(r.status, 0, agent + ': ' + r.stderr);
    assert.ok(!r.stdout.includes('ran '), agent + ': zn-gate was not run');
    assert.ok(!r.stdout.includes('AAAA') && !r.stdout.includes('BBBB'), agent + ': none of the output is passed on');
    assert.ok(r.stdout.length < 3000, agent + ': a small answer');
    const out = JSON.parse(r.stdout);
    if (agent === 'claude-code') {
      assert.strictEqual(out.hookSpecificOutput.hookEventName, 'PostToolUse');
      assert.strictEqual(out.hookSpecificOutput.updatedToolOutput, WITHHELD);
    } else if (agent === 'codex') {
      assert.strictEqual(out.decision, 'block');
      assert.match(out.reason, /output withheld/);
    } else {
      assert.strictEqual(out.updated_mcp_tool_output.text, WITHHELD);
    }
  }
  const oversizePosts = {
    'claude-code': () => [['session_id', 's'], ['tool_response', MID], ['hook_event_name', 'PostToolUse'], ['tool_name', 'Bash'], ['tool_input', { command: BIG() }]],
    codex: () => [['session_id', 's'], ['tool_response', MID], ['hook_event_name', 'PostToolUse'], ['tool_name', 'Bash'], ['tool_input', { command: BIG() }]],
    cursor: () => [['tool_output', MID], ['hook_event_name', 'postToolUse'], ['tool_name', 'MCP:fetch'], ['cwd', BIG()]],
  };
  test('an oversized post-tool event is withheld by the launcher, with the event name after 200 KiB', () => {
    for (const [agent, make] of Object.entries(oversizePosts)) checkOversizeWithheld(agent, run(['hook', agent], evText(make())));
  });
  test('an oversized post-tool event whose name comes after the limit is withheld too, by its output key', () => {
    for (const [agent, name, outputKey] of [['claude-code', 'PostToolUse', 'tool_response'], ['codex', 'PostToolUse', 'tool_response'], ['cursor', 'postToolUse', 'tool_output']]) {
      const text = evText([['tool_name', 'MCP:fetch'], [outputKey, BIG()], ['hook_event_name', name]]);
      assert.ok(text.indexOf('"hook_event_name"') > CAP);
      checkOversizeWithheld(agent, run(['hook', agent], text));
    }
  });
  test('an oversized event with no name in the text that was read and no output key is blocked, never passed', () => {
    for (const agent of ['claude-code', 'codex']) {
      const r = run(['hook', agent], evText([['tool_name', 'Write'], ['tool_input', { content: BIG() }], ['hook_event_name', 'PreToolUse']]));
      refused(r, /too large/);
      assert.strictEqual(r.stdout, '');
    }
    for (const [name, key] of [['beforeReadFile', 'content'], ['beforeShellExecution', 'command']]) {
      for (const nameFirst of [true, false]) {
        const pairs = nameFirst ? [['hook_event_name', name], [key, BIG()]] : [[key, BIG()], ['hook_event_name', name]];
        const c = run(['hook', 'cursor'], evText(pairs));
        refused(c, /too large/);
        const out = JSON.parse(c.stdout);
        assert.strictEqual(out.permission, 'deny');
        assert.ok(!out.updated_mcp_tool_output);
      }
    }
  });
  test('a hook_event_name inside the tool arguments or the tool output does not fool the launcher', () => {
    const decoy = { hook_event_name: 'PreToolUse', note: '"hook_event_name":"PreToolUse"', data: MID };
    checkOversizeWithheld('claude-code', run(['hook', 'claude-code'], evText([['tool_response', decoy], ['hook_event_name', 'PostToolUse'], ['cwd', BIG()]])));
    const pre = run(['hook', 'claude-code'], evText([['tool_input', { hook_event_name: 'PostToolUse', data: MID }], ['hook_event_name', 'PreToolUse'], ['cwd', BIG()]]));
    refused(pre, /too large/);
    assert.strictEqual(pre.stdout, '');
  });
  test('an oversized pre-tool event or prompt is blocked with a reason, and a Stop event passes with a warning', () => {
    for (const [agent, name] of [['claude-code', 'PreToolUse'], ['codex', 'UserPromptSubmit']]) {
      refused(run(['hook', agent], evText([['hook_event_name', name], ['cwd', BIG()]])), /too large/);
    }
    const c = run(['hook', 'cursor'], evText([['hook_event_name', 'beforeShellExecution'], ['command', BIG()]]));
    refused(c, /too large/);
    assert.strictEqual(JSON.parse(c.stdout).permission, 'deny');
    for (const agent of ['claude-code', 'codex']) {
      const s = run(['hook', agent], evText([['hook_event_name', 'Stop'], ['last_assistant_message', BIG()]]));
      assert.strictEqual(s.status, 0, s.stderr);
      assert.match(s.stderr, /Stop event/);
      assert.strictEqual(s.stdout, '');
    }
  });
  test('whenUnavailable allow lets an oversized pre-tool event pass but never an oversized tool output', () => {
    setConfig({ hooks: { whenUnavailable: 'allow' } });
    try {
      const pre = run(['hook', 'claude-code'], evText([['hook_event_name', 'PreToolUse'], ['cwd', BIG()]]));
      assert.strictEqual(pre.status, 0, pre.stderr);
      assert.match(pre.stderr, /passed through/);
      checkOversizeWithheld('claude-code', run(['hook', 'claude-code'], evText(oversizePosts['claude-code']())));
    } finally {
      setConfig({});
    }
  });
  test('an event just under the limit still goes to zn-gate', () => {
    // (the fake runner echoes the event, so the output buffer has to take it)
    const r = run(['hook', 'claude-code'], evText([['hook_event_name', 'PostToolUse'], ['tool_response', 'A'.repeat(CAP - 1024)]]), { maxBuffer: 2 * CAP });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout.slice(0, 60), /^ran claude-code /);
  });
  test('the top-level scan of the launcher is the same text as the runner has', () => {
    const region = (file) => {
      const t = fs.readFileSync(file, 'utf8');
      const a = t.indexOf('// BEGIN top-level scan');
      const b = t.indexOf('// END top-level scan');
      assert.ok(a >= 0 && b > a, file + ': markers not found');
      return t.slice(a, b);
    };
    assert.strictEqual(region(LAUNCHER), region(path.resolve(__dirname, '..', '..', 'packages', 'zn-gate', 'lib', 'hooks', 'runner.js')));
  });

  test('NODE_OPTIONS and NODE_PATH are not passed on to what zn-gate starts', () => {
    const extra = { 'lib/hooks/runner.js': "exports.main = async () => process.stdout.write(JSON.stringify([process.env.NODE_OPTIONS || null, process.env.NODE_PATH || null]));\n" };
    write(path.join(pkgDir, 'lib', 'hooks', 'runner.js'), extra['lib/hooks/runner.js']);
    setLock({ package: 'zn-gate', version: '9.9.9', files: { ...files, 'lib/hooks/runner.js': sha(path.join(pkgDir, 'lib', 'hooks', 'runner.js')) } });
    const r = run(['hook', 'claude-code'], '{}', { env: { NODE_OPTIONS: '--max-old-space-size=200', NODE_PATH: tmp } });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(JSON.parse(r.stdout), [null, null]);
    setLock({ package: 'zn-gate', version: '9.9.9', files });
    installPackage();
  });

  test('every candidate is tried: an old copy first on PATH does not hide the pinned one', () => {
    const oldBin = path.join(tmp, 'old', WIN ? '' : 'bin');
    const oldPkg = WIN ? path.join(tmp, 'old', 'node_modules', 'zn-gate') : path.join(tmp, 'old', 'lib', 'node_modules', 'zn-gate');
    write(path.join(oldPkg, 'package.json'), JSON.stringify({ name: 'zn-gate', version: '1.0.0' }));
    write(path.join(oldPkg, 'bin', 'cli.js'), '');
    if (WIN) write(path.join(oldBin, 'zn-gate.cmd'), '@echo off\r\n');
    else { fs.mkdirSync(oldBin, { recursive: true }); fs.symlinkSync(path.join(oldPkg, 'bin', 'cli.js'), path.join(oldBin, 'zn-gate')); }
    const r = run(['hook', 'codex'], '{}', { path: oldBin + path.delimiter + binDir });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /^ran codex/);
  });

  test('zn-gate-mcp ignores ZN_CLOUD and ZN_API_KEY from the environment: local rules only', () => {
    const r = run(['zn-gate-mcp'], undefined, { env: { ZN_CLOUD: '1', ZN_API_KEY: 'zn_fakekeyfakekeyfake1', ZN_LOCAL_ONLY: 'false' } });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout, 'zn-gate-mcp true true - - - -');
  });

  test('zn-gate-mcp stays local when the plugin key option is empty or not expanded', () => {
    for (const v of ['', '   ', '${user_config.api_key}', 'short']) {
      const r = run(['zn-gate-mcp'], undefined, { env: { ZN_PLUGIN_API_KEY: v } });
      assert.strictEqual(r.status, 0, r.stderr);
      assert.strictEqual(r.stdout, 'zn-gate-mcp true true - - - -', JSON.stringify(v));
    }
  });

  test('zn-gate-mcp uses the plugin key option for the cloud, on the default endpoint only', () => {
    const r = run(['zn-gate-mcp', 'claude-code'], undefined, { env: { ZN_PLUGIN_API_KEY: 'zn_pluginkeypluginkey1', ZN_API_KEY: 'zn_envkeyenvkeyenvkey1', ZN_API_URL: 'https://example.invalid/x', ZN_STAGE: 'dev', ZN_LOCAL_ONLY: 'true', NODE_TLS_REJECT_UNAUTHORIZED: '0' } });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout, 'zn-gate-mcp  false 1 zn_pluginkeypluginkey1 - -');
  });

  test('zn-gate-mcp ignores ZN_PLUGIN_API_KEY unless started for Claude Code', () => {
    for (const args of [['zn-gate-mcp'], ['zn-gate-mcp', 'cursor']]) {
      const r = run(args, undefined, { env: { ZN_PLUGIN_API_KEY: 'zn_pluginkeypluginkey1' } });
      assert.strictEqual(r.status, 0, r.stderr);
      assert.strictEqual(r.stdout, 'zn-gate-mcp true true - - - -', args.join(' '));
    }
  });

  test('a bundled plugin uses only its own vendor/zn-gate copy', () => {
    const vendor = path.join(tmp, 'plugin-test', 'vendor', 'zn-gate');
    for (const [rel, text] of Object.entries(SOURCES)) write(path.join(vendor, ...rel.split('/')), text);
    setLock({ package: 'zn-gate', version: '9.9.9', files, bundled: 'vendor/zn-gate' });
    try {
      // packageDir in ~/.zn/config.json and zn-gate on PATH are ignored.
      setConfig({ plugin: { packageDir: path.join(tmp, 'nowhere') } });
      const r = run(['hook', 'codex'], '{"x":3}', { path: path.join(tmp, 'empty-bin') });
      assert.strictEqual(r.status, 0, r.stderr);
      assert.match(r.stdout, /^ran codex/);
      // A changed file in the bundled copy is refused, even with a good copy on PATH.
      setConfig({});
      fs.appendFileSync(path.join(vendor, 'lib', 'hooks', 'policy.js'), '// changed\n');
      const changed = run(['hook', 'codex'], '{}');
      refused(changed, /was changed/);
      assert.doesNotMatch(changed.stderr, /npm/);
      assert.match(changed.stderr, /Reinstall the zn-gate plugin/);
      // A missing bundled copy is refused with the same hint.
      fs.rmSync(path.join(tmp, 'plugin-test', 'vendor'), { recursive: true, force: true });
      refused(run(['hook', 'codex'], '{}'), /vendor\/zn-gate\) is missing\. Reinstall the zn-gate plugin/);
      // No fallback to another copy: a good copy in the plugin's node_modules and in packageDir is not used.
      const own = path.join(tmp, 'plugin-test', 'node_modules', 'zn-gate');
      for (const [rel, text] of Object.entries(SOURCES)) write(path.join(own, ...rel.split('/')), text);
      setConfig({ plugin: { packageDir: pkgDir } });
      refused(run(['hook', 'codex'], '{}'), /is missing/);
      fs.rmSync(path.join(tmp, 'plugin-test', 'node_modules'), { recursive: true, force: true });
      setConfig({});
      // A bundled folder that is a link (a junction on Windows) is refused.
      fs.mkdirSync(path.join(tmp, 'plugin-test', 'vendor'), { recursive: true });
      fs.symlinkSync(pkgDir, vendor, WIN ? 'junction' : 'dir');
      refused(run(['hook', 'codex'], '{}'), /vendor\/zn-gate folder is a symbolic link/);
      fs.rmSync(path.join(tmp, 'plugin-test', 'vendor'), { recursive: true, force: true });
      // A folder without zn-gate's package.json is refused with the plugin hint.
      fs.mkdirSync(vendor, { recursive: true });
      refused(run(['hook', 'codex'], '{}'), /does not hold zn-gate\. Reinstall the zn-gate plugin/);
    } finally {
      fs.rmSync(path.join(tmp, 'plugin-test', 'vendor'), { recursive: true, force: true });
      setConfig({});
      setLock({ package: 'zn-gate', version: '9.9.9', files });
    }
  });

  test('a lock file with another bundled path is invalid', () => {
    try {
      for (const bundled of ['node_modules/zn-gate', 'vendor\\zn-gate', './vendor/zn-gate', null]) {
        setLock({ package: 'zn-gate', version: '9.9.9', files, bundled });
        refused(run(['hook', 'codex'], '{}'), /lock file/);
        const mcp = run(['secrets-mcp']);
        assert.strictEqual(mcp.status, 1, mcp.stdout);
        assert.match(mcp.stderr, /lock file/);
      }
    } finally {
      setLock({ package: 'zn-gate', version: '9.9.9', files });
    }
  });

  test('an ES module outside the verified package is never loaded', () => {
    // A package next to zn-gate in node_modules: Node would find it by walking up from the package.
    const outside = path.join(path.dirname(pkgDir), 'outside-dep');
    write(path.join(outside, 'package.json'), '{"name": "outside-dep", "type": "module", "exports": "./index.js"}\n');
    write(path.join(outside, 'index.js'), "export const name = 'outside';\n");
    try {
      const r = run(['hook', 'codex'], '{"escape":1}');
      if (typeof require('module').registerHooks === 'function') {
        refused(r, /refusing to load .*outside-dep.*not one of the verified zn-gate files/);
        assert.doesNotMatch(r.stdout, /LOADED/);
        // The verified ES module of the package still loads.
        const ok = run(['hook', 'codex'], '{"x":4}');
        assert.strictEqual(ok.status, 0, ok.stderr);
        assert.match(ok.stdout, / esm \{"x":4\}$/);
      } else {
        // Node.js before 22.15: hooks rely on the release build's import check.
        process.stdout.write('# skip: module.registerHooks is not available on ' + process.version + '\n');
      }
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test('modules Node loads stay inside the verified files, in both guard modes', () => {
    const nm = path.dirname(pkgDir);
    write(path.join(nm, 'outside-dep', 'package.json'), '{"name": "outside-dep", "type": "module", "exports": "./index.js"}\n');
    write(path.join(nm, 'outside-dep', 'index.js'), "export const name = 'outside';\n");
    write(path.join(nm, 'outside-cjs', 'package.json'), '{"name": "outside-cjs", "main": "index.js"}\n');
    write(path.join(nm, 'outside-cjs', 'index.js'), "exports.name = 'outside-cjs';\n");
    // Without module.registerHooks, as on Node.js before 22.15: the MCP servers use module.register.
    const preload = path.join(tmp, 'no-register-hooks.js');
    write(preload, "require('module').registerHooks = undefined;\n");
    const modes = [['default', {}], ['thread', { NODE_OPTIONS: '--require ' + JSON.stringify(preload) }]];
    try {
      for (const [mode, env] of modes) {
        if (mode === 'default' && typeof require('module').registerHooks !== 'function') continue;
        for (const name of ['outside-dep', 'cjs-dep']) {
          const r = run(['secrets-mcp'], undefined, { env: { ...env, ZN_TEST_IMPORT: name } });
          assert.strictEqual(r.status, 0, r.stderr);
          assert.match(r.stdout, /^REFUSED zn plugin: refusing to load .*outside-(dep|cjs).*not one of the verified zn-gate files/, mode + ' ' + name);
        }
        const ok = run(['secrets-mcp'], undefined, { env: { ...env, ZN_TEST_IMPORT: 'esm-dep' } });
        assert.strictEqual(ok.stdout, 'LOADED esm', mode);
      }
    } finally {
      for (const d of ['outside-dep', 'outside-cjs']) fs.rmSync(path.join(nm, d), { recursive: true, force: true });
    }
  });

  test('a module changed after the check runs as checked; data: URLs are refused', () => {
    if (typeof require('module').registerHooks !== 'function') {
      process.stdout.write('# skip: module.registerHooks is not available on ' + process.version + '\n');
      return;
    }
    try {
      const r = run(['hook', 'codex'], '{"tamper":1}');
      assert.strictEqual(r.status, 0, r.stderr);
      assert.strictEqual(r.stdout, 'esm-dep is esm');
      write(path.join(pkgDir, 'node_modules', 'esm-dep', 'index.js'), SOURCES['node_modules/esm-dep/index.js']);
      refused(run(['hook', 'codex'], '{"dataurl":1}'), /refusing to load data:/);
    } finally {
      write(path.join(pkgDir, 'node_modules', 'esm-dep', 'index.js'), SOURCES['node_modules/esm-dep/index.js']);
    }
  });

  test('plugin options exported to hooks never reach zn-gate', () => {
    const code = 'require(' + JSON.stringify(LAUNCHER) + ');' +
      'process.stdout.write(Object.keys(process.env).filter((k) => /^CLAUDE_PLUGIN_OPTION_/i.test(k)).join(",") || "none")';
    const r = spawnSync(process.execPath, ['-e', code], {
      encoding: 'utf8',
      env: { PATH: binDir, HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot || '', CLAUDE_PLUGIN_OPTION_API_KEY: 'zn_pluginkeypluginkey1', claude_plugin_option_other: 'x' },
    });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout, 'none');
    // Control: the same variables are in the environment of a process that does not load the launcher.
    const control = spawnSync(process.execPath, ['-e', 'process.stdout.write(Object.keys(process.env).filter((k) => /^CLAUDE_PLUGIN_OPTION_/i.test(k)).sort().join(","))'], {
      encoding: 'utf8',
      env: { PATH: binDir, HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot || '', CLAUDE_PLUGIN_OPTION_API_KEY: 'zn_pluginkeypluginkey1', claude_plugin_option_other: 'x' },
    });
    assert.strictEqual(control.status, 0, control.stderr);
    assert.match(control.stdout, /CLAUDE_PLUGIN_OPTION_API_KEY/);
  });

  test('the copy in the plugin folder is used, and checked like any other', () => {
    const own = path.join(tmp, 'plugin-test', 'node_modules', 'zn-gate');
    for (const [rel, text] of Object.entries(SOURCES)) write(path.join(own, ...rel.split('/')), text);
    const noPath = { path: path.join(tmp, 'empty-bin') };
    const r = run(['hook', 'codex'], '{"x":2}', noPath);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout, 'ran codex policy dep data esm {"x":2}');
    // A changed copy is refused; the one on PATH is used instead when there is one.
    write(path.join(own, 'lib', 'hooks', 'policy.js'), "exports.name = 'changed';\n");
    refused(run(['hook', 'claude-code'], undefined, noPath), /does not match the published zn-gate/);
    assert.strictEqual(run(['hook', 'codex'], '{"x":3}').stdout, 'ran codex policy dep data esm {"x":3}');
    fs.rmSync(path.join(tmp, 'plugin-test', 'node_modules'), { recursive: true, force: true });
  });

  test('a lock without digests is refused', () => {
    setLock({ package: 'zn-gate', version: '9.9.9', files: {} });
    refused(run(['hook', 'claude-code']), /development build/);
    setLock({ package: 'zn-gate', version: '9.9.9', files });
  });

  test('check is silent when everything is in place and never blocks', () => {
    const ok = run(['check', 'claude-code']);
    assert.strictEqual(ok.status, 0);
    assert.strictEqual(ok.stdout, '');
    const missing = run(['check', 'claude-code'], undefined, { path: path.join(tmp, 'empty-bin') });
    assert.strictEqual(missing.status, 0);
    assert.match(JSON.parse(missing.stdout).systemMessage, /not installed/);
  });

  test('check warns about hooks also installed in settings.json', () => {
    write(path.join(tmp, 'claude-config', 'settings.json'), JSON.stringify({
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '"/usr/bin/node" "/x/lib/hooks/runner.js" claude-code' }] }] },
    }));
    const r = run(['check', 'claude-code'], undefined, { env: { CLAUDE_CONFIG_DIR: path.join(tmp, 'claude-config') } });
    assert.match(JSON.parse(r.stdout).systemMessage, /zn hooks uninstall claude-code/);
  });

  // The parallel tree check must give the same answer as the sequential one on every kind of tree.
  const treeTools = require(LAUNCHER);
  const makeTree = (name) => {
    const dir = path.join(tmp, 'par-' + name);
    const lock = { files: {} };
    for (let i = 0; i < 40; i++) {
      const rel = 'lib/d' + (i % 5) + '/f' + i + '.js';
      const body = 'module.exports=' + i + ';';
      write(path.join(dir, rel), body);
      lock.files[rel] = crypto.createHash('sha256').update(body).digest('hex');
    }
    return { dir, lock };
  };
  const sameAnswer = async (c, what, want) => {
    const a = treeTools.readVerified(c.dir, c.lock);
    const b = await treeTools.readVerifiedAsync(c.dir, c.lock);
    assert.strictEqual(Boolean(b.files), Boolean(a.files), what);
    if (want) {
      assert.match(a.error, want, what);
      assert.match(b.error, want, what);
    }
    if (a.files) assert.deepStrictEqual([...b.files.keys()].sort(), [...a.files.keys()].sort(), what);
    return b;
  };
  const asyncTests = [];
  const atest = (name, fn) => asyncTests.push([name, fn]);
  atest('parallel check: a good tree of more files than the read concurrency gives the same files as the sequential check', async () => {
    const c = makeTree('good');
    const r = await sameAnswer(c, 'good');
    assert.strictEqual(r.files.size, 40);
    assert.strictEqual(r.files.get('lib/d3/f3.js').toString(), 'module.exports=3;');
  });
  atest('parallel check: one changed byte in any file is refused, like the sequential check', async () => {
    for (const rel of ['lib/d0/f0.js', 'lib/d4/f39.js', 'lib/d2/f22.js']) {
      const c = makeTree('chg-' + rel.replace(/\W/g, ''));
      fs.appendFileSync(path.join(c.dir, rel), ' ');
      await sameAnswer(c, rel, new RegExp(rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' was changed'));
    }
  });
  atest('parallel check: an extra file, an extra directory, a missing file and a link are refused, like the sequential check', async () => {
    let c = makeTree('extra-file');
    write(path.join(c.dir, 'lib', 'd1', 'extra.js'), 'x');
    await sameAnswer(c, 'extra file', /unexpected file lib\/d1\/extra\.js/);
    c = makeTree('extra-dir');
    fs.mkdirSync(path.join(c.dir, 'node_modules'));
    await sameAnswer(c, 'extra dir', /unexpected directory node_modules/);
    c = makeTree('missing');
    fs.rmSync(path.join(c.dir, 'lib', 'd1', 'f1.js'));
    await sameAnswer(c, 'missing', /f1\.js is missing/);
    if (!WIN) {
      c = makeTree('link');
      fs.rmSync(path.join(c.dir, 'lib', 'd2', 'f2.js'));
      fs.symlinkSync(path.join(c.dir, 'lib', 'd3', 'f3.js'), path.join(c.dir, 'lib', 'd2', 'f2.js'));
      await sameAnswer(c, 'link', /f2\.js is a symbolic link/);
    }
  });
  atest('parallel check: when several files changed, the first one in walk order is reported', async () => {
    const c = makeTree('two-changed');
    fs.appendFileSync(path.join(c.dir, 'lib', 'd4', 'f39.js'), ' ');
    fs.appendFileSync(path.join(c.dir, 'lib', 'd0', 'f0.js'), ' ');
    const a = treeTools.readVerified(c.dir, c.lock);
    const b = await treeTools.readVerifiedAsync(c.dir, c.lock);
    assert.strictEqual(b.error, a.error);
  });
  atest('parallel check: a file that cannot be read refuses the hook (exit 2) and does not let the call run', async () => {
    const c = makeTree('unreadable');
    fs.rmSync(path.join(c.dir, 'lib', 'd0', 'f0.js'));
    fs.mkdirSync(path.join(c.dir, 'lib', 'd0', 'f0.js'));
    const b = await treeTools.readVerifiedAsync(c.dir, c.lock);
    assert.ok(b.error, 'a directory where a locked file should be is refused');
  });
  atest('the launcher asks for a larger file thread pool unless the caller set one', async () => {
    const src = fs.readFileSync(LAUNCHER, 'utf8');
    assert.match(src, /if \(!process\.env\.UV_THREADPOOL_SIZE\) process\.env\.UV_THREADPOOL_SIZE = '16';/);
  });
  (async () => {
    for (const [name, fn] of asyncTests) {
      await fn();
      n++;
      process.stdout.write('ok ' + n + ' - ' + name + '\n');
    }
    process.stdout.write('1..' + n + '\n');
  })().catch((err) => {
    process.stderr.write(String((err && err.stack) || err) + '\n');
    process.exitCode = 1;
  });
  // ---- Every agent the launcher supports gets the same scenarios --------------------------------------------------
  // The ids are read from the launcher, so a new agent is covered by default. The four below are the ones the plugin ships
  // hook files for; the other agents of docs/by-agent.md are not launcher agents (see the last test of this group).
  const supportedIds = (() => {
    const m = /const SUPPORTED_AGENTS = new Set\(\[([^\]]*)\]\)/.exec(fs.readFileSync(LAUNCHER, 'utf8'));
    assert.ok(m, 'SUPPORTED_AGENTS not found');
    return m[1].split(',').map((x) => x.trim().replace(/^'|'$/g, '')).filter(Boolean);
  })();
  for (const id of ['claude-code', 'codex', 'cursor', 'zcode']) assert.ok(supportedIds.includes(id), id + ' is not a launcher agent any more');
  const preEvent = (agent) => JSON.stringify(agent === 'cursor'
    ? { hook_event_name: 'beforeShellExecution', command: 'ls' }
    : { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
  // A refusal in the format of the agent: exit 2, the reason on stderr, and Cursor's deny answer (and nothing else) on stdout.
  function denied(agent, r, re) {
    refused(r, re);
    if (agent === 'cursor') assert.strictEqual(JSON.parse(r.stdout).permission, 'deny', agent);
    else assert.strictEqual(r.stdout, '', agent + ': nothing on stdout');
  }
  const relockRunner = (body) => relock('lib/hooks/runner.js', body);

  test('every launcher agent: the verified package runs and receives the agent id', () => {
    setConfig({});
    for (const id of supportedIds) {
      const r = run(['hook', id], preEvent(id));
      assert.strictEqual(r.status, 0, id + ': ' + r.stderr);
      assert.ok(r.stdout.startsWith('ran ' + id + ' policy dep data esm '), id + ': ' + r.stdout);
    }
  });

  test('every launcher agent: a missing package is refused in its format, and passes only with whenUnavailable allow', () => {
    const noPkg = { path: path.join(tmp, 'empty-bin') };
    try {
      for (const id of supportedIds) {
        setConfig({});
        denied(id, run(['hook', id], preEvent(id), noPkg), /not installed/);
        setConfig({ hooks: { whenUnavailable: 'allow' } });
        const r = run(['hook', id], preEvent(id), noPkg);
        assert.strictEqual(r.status, 0, id + ': ' + r.stderr);
        assert.match(r.stderr, /passed through/, id);
      }
    } finally {
      setConfig({});
    }
  });

  test('every launcher agent: a changed file, an extra file, an exception and an odd exit code are refused', () => {
    try {
      for (const id of supportedIds) {
        installPackage();
        setLock({ package: 'zn-gate', version: '9.9.9', files });
        fs.appendFileSync(path.join(pkgDir, 'lib', 'hooks', 'policy.js'), '// changed\n');
        denied(id, run(['hook', id], preEvent(id)), /lib\/hooks\/policy\.js was changed/);
        installPackage();
        write(path.join(pkgDir, 'lib', 'hooks', 'policy'), 'process.exit(0);\n');
        denied(id, run(['hook', id], preEvent(id)), /unexpected file lib\/hooks\/policy/);
        installPackage();
        denied(id, run(['hook', id], '{"throw":1}'), /runner exploded/);
        relockRunner('exports.main = async () => { process.exit(3); };\n');
        denied(id, run(['hook', id], preEvent(id)), /ended with exit code/);
      }
    } finally {
      setLock({ package: 'zn-gate', version: '9.9.9', files });
      installPackage();
    }
  });

  test('every launcher agent: an oversized pre-tool event is refused with a reason, never passed to zn-gate', () => {
    for (const id of supportedIds) {
      const name = id === 'cursor' ? 'beforeShellExecution' : 'PreToolUse';
      const r = run(['hook', id], evText([['hook_event_name', name], ['cwd', BIG()]]));
      denied(id, r, /too large/);
    }
  });

  test('every launcher agent: check never blocks, is silent when the package is in place and reports a missing one', () => {
    for (const id of supportedIds) {
      const ok = run(['check', id]);
      assert.strictEqual(ok.status, 0, id);
      assert.strictEqual(ok.stdout, '', id);
      assert.strictEqual(ok.stderr, '', id);
      const missing = run(['check', id], undefined, { path: path.join(tmp, 'empty-bin') });
      assert.strictEqual(missing.status, 0, id);
      // Claude Code reads a systemMessage on stdout; the other agents get the text on stderr.
      const text = id === 'claude-code' ? JSON.parse(missing.stdout).systemMessage : missing.stderr;
      assert.match(text, /not installed/, id);
      if (id !== 'claude-code') assert.strictEqual(missing.stdout, '', id);
    }
  });

  test('zn-gate-mcp stays local for every launcher agent except Claude Code, even with the plugin key option set', () => {
    for (const id of supportedIds.filter((x) => x !== 'claude-code')) {
      const r = run(['zn-gate-mcp', id], undefined, { env: { ZN_PLUGIN_API_KEY: 'zn_pluginkeypluginkey1' } });
      assert.strictEqual(r.status, 0, id + ': ' + r.stderr);
      assert.strictEqual(r.stdout, 'zn-gate-mcp true true - - - -', id);
    }
  });

  // The npm global layouts, built here the way the file already builds the Linux one: Windows (<prefix>\zn-gate.cmd next to
  // <prefix>\node_modules, simulated on Linux and macOS with a .cmd file, no real Windows), macOS and Linux with a plain copy
  // of the executable instead of a link, and a relative PATH entry, which must never be searched. Real Windows and macOS
  // runs are in the plugins and windows-paths workflows; the case-insensitive file system of macOS is not simulated.
  test('the Windows-style layout is found by its .cmd file, and a relative PATH entry is never searched', () => {
    const base = path.join(tmp, 'layouts');
    const winPrefix = path.join(base, 'win');
    for (const [rel, text] of Object.entries(SOURCES)) write(path.join(winPrefix, 'node_modules', 'zn-gate', ...rel.split('/')), text);
    write(path.join(winPrefix, 'zn-gate.cmd'), '@echo off\r\n');
    const viaCmd = run(['hook', 'codex'], '{"x":5}', { path: winPrefix });
    assert.strictEqual(viaCmd.status, 0, viaCmd.stderr);
    assert.strictEqual(viaCmd.stdout, 'ran codex policy dep data esm {"x":5}');
    // A copy of the executable, not a link: <prefix>/bin/zn-gate next to <prefix>/lib/node_modules/zn-gate.
    const plain = path.join(base, 'plain');
    for (const [rel, text] of Object.entries(SOURCES)) write(path.join(plain, 'lib', 'node_modules', 'zn-gate', ...rel.split('/')), text);
    write(path.join(plain, 'bin', 'zn-gate'), '#!/usr/bin/env node\n');
    const viaCopy = run(['hook', 'cursor'], preEvent('cursor'), { path: path.join(plain, 'bin') });
    assert.strictEqual(viaCopy.status, 0, viaCopy.stderr);
    assert.ok(viaCopy.stdout.startsWith('ran cursor '), viaCopy.stdout);
    // The same layouts, found only through a relative PATH entry: refused, not run.
    for (const rel of [path.relative(process.cwd(), winPrefix), path.relative(process.cwd(), path.join(plain, 'bin'))]) {
      assert.ok(!path.isAbsolute(rel) || WIN, 'a relative path was built: ' + rel);
      const r = run(['hook', 'codex'], '{}', { path: rel });
      refused(r, /not installed/);
      assert.strictEqual(r.stdout, '');
    }
    // A Windows-style layout with a changed file is refused like any other.
    fs.appendFileSync(path.join(winPrefix, 'node_modules', 'zn-gate', 'lib', 'hooks', 'policy.js'), '// changed\n');
    refused(run(['hook', 'claude-code'], undefined, { path: winPrefix }), /does not match the published zn-gate/);
    fs.rmSync(base, { recursive: true, force: true });
  });

  test('every agent of docs/by-agent.md that has no launcher hook is refused, never run', () => {
    const doc = fs.readFileSync(path.resolve(__dirname, '..', '..', 'docs', 'by-agent.md'), 'utf8');
    const ids = [...doc.matchAll(/zn hooks install ([a-z][a-z0-9-]*)/g)].map((m) => m[1]);
    const unique = [...new Set(ids)];
    assert.ok(unique.length >= 8, 'docs/by-agent.md lists the agents with hooks: ' + unique.join(','));
    const { listAdapters } = require('../../packages/zn-gate/lib/agents');
    let refusedCount = 0;
    for (const id of unique) {
      assert.ok(listAdapters().includes(id), id + ' of docs/by-agent.md is not an adapter of the package');
      if (supportedIds.includes(id)) continue;
      const r = run(['hook', id], preEvent(id));
      assert.strictEqual(r.status, 1, id + ': ' + r.stdout + r.stderr);
      assert.match(r.stderr, /unknown agent/, id);
      assert.strictEqual(r.stdout, '', id);
      refusedCount++;
    }
    assert.ok(refusedCount >= 4, 'agents without a launcher hook checked: ' + refusedCount);
    // No agent at all is a usage error too, never a pass.
    const none = run(['hook']);
    assert.strictEqual(none.status, 1);
    assert.strictEqual(none.stdout, '');
    assert.match(none.stderr, /unknown agent/);
  });

  test('unknown agent is a usage error', () => {
    const r = run(['hook', 'other']);
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /unknown agent "other"/);
    assert.strictEqual(r.stdout, '');
  });
  test('the launcher usage lists the agents it supports, and each one is an adapter of the package', () => {
    const { listAdapters } = require('../../packages/zn-gate/lib/agents');
    const src = fs.readFileSync(LAUNCHER, 'utf8');
    const m = /const SUPPORTED_AGENTS = new Set\(\[([^\]]*)\]\)/.exec(src);
    assert.ok(m, 'SUPPORTED_AGENTS not found');
    const ids = m[1].split(',').map((x) => x.trim().replace(/^'|'$/g, '')).filter(Boolean);
    assert.ok(ids.length > 0);
    for (const id of ids) assert.ok(listAdapters().includes(id), id + ' is not an adapter of the package');
    const r = run([]);
    assert.strictEqual(r.status, 1);
    assert.ok(r.stderr.includes('hook <' + ids.join('|') + '>'), r.stderr);
  });
} finally {
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
}
