'use strict';

// zn hooks install cursor | gemini: the hook command goes through the launcher, so a Node.js that is gone
// blocks (exit 2, documented by both agents) instead of letting the call run (both fail open when a hook
// fails). Antigravity documents nothing about hook failures, so its launcher answers the deny JSON it does
// document ({decision, reason}, exit 0); `check` reports the missing Node.js. Values are fake. Everything runs in a temporary home.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { getAdapter } = require('../lib/agents');
const cfg = require('../lib/agents/config-file');
const launcher = require('../lib/agents/launcher');
const { check } = require('../lib/check');
const { tempDir } = require('./helpers/tmp');
const { WIN, SH, fwd, pathList, shEnv, ensureShLauncher, putNode } = require('./helpers/git_bash');
const { winCmdRe } = require('./helpers/wincmd');

const RUNNER = path.resolve(__dirname, '..', 'lib', 'hooks', 'runner.js');
const posix = process.platform !== 'win32';
// The sh launcher runs in sh (Git Bash on Windows). A Windows install writes none for Cursor, Gemini or Antigravity: their hooks are
// PowerShell there, so these tests write the launcher the way the other systems do and run it in Git Bash.
const needSh = !SH && 'needs sh (Git Bash on Windows)';
// Windows: check reads the hook entry (a PowerShell script there), not the launcher.
const WIN_CHECK = !posix && 'a Windows install has no sh launcher for check to read (its PowerShell hook is covered by the windows tests)';
const BIN_TAIL = WIN ? [] : ['/usr/bin', '/bin'];
const GONE = '/nonexistent/node-gone/bin/node';
const reinstall = (id) => 'install zn-gate again for the Node.js you use now: run `npm install -g zn-gate`, then `zn hooks install ' + id + '`, in your own terminal';

// On Windows the install writes no launcher: write it as the other systems do (same hook timeout), to run it in Git Bash.
function shLauncher(id, env, home, nodePath, runnerPath) {
  if (!WIN) return launcher.launcherFile(id, { env, home });
  const a = getAdapter(id);
  return ensureShLauncher(id, { env, home, nodePath, runnerPath, timeoutS: a.HOOK_TIMEOUT_S || a.HOOK_TIMEOUT_MS / 1000 });
}

function setup(t, id, nodePath, withSh = true) {
  const home = tempDir(t, 'zn-more-launchers-');
  const env = { HOME: home, ZN_HOME: path.join(home, '.zn'), PATH: process.env.PATH };
  const adapter = getAdapter(id);
  adapter.install({ env, home, nodePath, runnerPath: RUNNER, mcp: false });
  const file = withSh ? shLauncher(id, env, home, nodePath, RUNNER) : launcher.launcherFile(id, { env, home });
  return { home, env, adapter, file };
}

function run(file, event, pathValue) {
  return spawnSync(SH, [fwd(file), event], { input: '{}', encoding: 'utf8', env: shEnv({ PATH: pathValue, HOME: '/nonexistent' }) });
}

const stateOf = async (t, ctx, id, pathValue) =>
  (await check({ home: ctx.home, env: { ...ctx.env, PATH: pathValue }, cwd: tempDir(t, 'zn-more-launchers-cwd-') })).results.find((x) => x.id === id);

test('cursor: user install writes the launcher; the events that can deny block, postToolUse only warns', { skip: needSh }, (t) => {
  const { home, env, adapter, file } = setup(t, 'cursor', GONE);
  assert.ok(file.startsWith(path.join(home, '.zn', 'hooks')));
  const data = JSON.parse(fs.readFileSync(adapter.hooksFile({ env, home }), 'utf8'));
  for (const ev of adapter.EVENTS) {
    const h = data.hooks[ev][0];
    if (WIN) assert.match(require('../lib/shell-quote').windowsCommandScript(h.command), / # zn hook cursor$/, ev + ': Windows runs PowerShell, the sh launcher is only run here by hand');
    else assert.equal(h.command, "'" + file + "' " + ev);
    assert.ok(cfg.isOurs(h.command, 'cursor'));
  }
  assert.equal(data.hooks.beforeReadFile[0].failClosed, true, 'failClosed stays');
  const bin = tempDir(t, 'zn-more-launchers-bin-');
  for (const ev of ['beforeMCPExecution', 'beforeReadFile', 'beforeShellExecution', 'beforeSubmitPrompt', 'preToolUse']) {
    const r = run(file, ev, bin);
    assert.equal(r.status, 2, ev);
    assert.match(r.stderr, winCmdRe(/zn hooks install cursor/));
    assert.equal(r.stdout, '');
  }
  const post = run(file, 'postToolUse', bin);
  assert.equal(post.status, 0);
  assert.match(post.stderr, winCmdRe(/NOT protecting this session.*zn hooks install cursor/));
  assert.equal(post.stdout, '');
});

test('cursor: with the recorded Node.js the launcher runs the real hook', { skip: needSh }, (t) => {
  const { file } = setup(t, 'cursor', process.execPath);
  const dir = tempDir(t, 'zn-more-launchers-proj-');
  fs.writeFileSync(path.join(dir, '.env'), 'API_KEY=sk-test-EXAMPLE0000000000000000\n');
  const r = spawnSync(SH, [fwd(file), 'beforeReadFile'], { input: JSON.stringify({ hook_event_name: 'beforeReadFile', cwd: dir, file_path: path.join(dir, '.env'), content: 'x', workspace_roots: [dir] }), encoding: 'utf8', env: shEnv({ PATH: process.env.PATH, HOME: '/nonexistent' }) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"permission":\s*"deny"/);
});

test('cursor: uninstall removes the launcher; a project install writes none', (t) => {
  const { env, home, adapter, file } = setup(t, 'cursor', process.execPath);
  assert.ok(fs.existsSync(file));
  adapter.uninstall({ env, home, removeLauncher: true });
  assert.equal(fs.existsSync(file), false);
  const proj = tempDir(t, 'zn-more-launchers-proj-');
  adapter.install({ scope: 'project', projectDir: proj, env, home, nodePath: process.execPath, runnerPath: RUNNER });
  const pcmd = JSON.parse(fs.readFileSync(path.join(proj, '.cursor', 'hooks.json'), 'utf8')).hooks.preToolUse[0].command;
  if (WIN) assert.ok(launcher.isProjectWindowsScript(require('../lib/shell-quote').windowsCommandScript(pcmd), 'cursor'));
  else assert.ok(launcher.isProjectGuard(pcmd, 'cursor'));
  assert.equal(fs.existsSync(file), false);
});

test('cursor: check reports the Node.js that is gone with the reinstall fix', { skip: WIN_CHECK }, async (t) => {
  const ctx = setup(t, 'cursor', process.execPath);
  fs.writeFileSync(ctx.file, fs.readFileSync(ctx.file, 'utf8').replace(/^ZN_NODE=.*$/m, "ZN_NODE='" + GONE + "'"));
  const r = await stateOf(t, ctx, 'cursor', tempDir(t, 'zn-more-launchers-bin-'));
  assert.equal(r.state, 'not-protected');
  assert.match(r.problem, /Node\.js \(\/nonexistent\/node-gone\/bin\/node\) is no longer there/);
  assert.equal(r.fix, reinstall('cursor'));
});

test('cursor windows: each event is an inline PowerShell script that blocks with the deny JSON and exit 0', (t) => {
  const home = tempDir(t, 'zn-more-launchers-win-');
  const adapter = getAdapter('cursor');
  adapter.install({ home, env: { HOME: home, ZN_HOME: path.join(home, '.zn') }, platform: 'win32', nodePath: 'C:\\n\\node.exe', runnerPath: 'C:\\z\\runner.js' });
  const data = JSON.parse(fs.readFileSync(adapter.hooksFile({ home }), 'utf8'));
  const script = (ev) => require('../lib/shell-quote').windowsCommandScript(data.hooks[ev][0].command);
  assert.match(script('beforeShellExecution'), /"permission":"deny".*Error\.WriteLine\(.*\); exit 0 # zn hook cursor$/);
  assert.match(script('postToolUse'), /exit 0 # zn hook cursor$/);
  assert.ok(cfg.isOurs(data.hooks.preToolUse[0].command, 'cursor'));
  assert.equal(fs.existsSync(launcher.launcherFile('cursor', { home, env: { ZN_HOME: path.join(home, '.zn') } })), false);
});

test('gemini: user install writes the launcher; BeforeTool blocks with exit 2 when the Node.js is gone', { skip: needSh }, (t) => {
  const { home, env, adapter, file } = setup(t, 'gemini', GONE);
  const data = JSON.parse(fs.readFileSync(adapter.settingsFile({ env, home }), 'utf8'));
  const h = data.hooks.BeforeTool[0].hooks[0];
  if (WIN) assert.match(require('../lib/shell-quote').windowsCommandScript(h.command), / # zn hook gemini$/, 'Windows runs PowerShell, the sh launcher is only run here by hand');
  else assert.equal(h.command, "'" + file + "' BeforeTool");
  assert.ok(cfg.isOurs(h.command, 'gemini'));
  const r = run(file, 'BeforeTool', tempDir(t, 'zn-more-launchers-bin-'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, winCmdRe(/zn hooks install gemini/));
  assert.equal(r.stdout, '');
});

test('gemini: with the recorded Node.js the launcher runs the real hook', { skip: needSh }, (t) => {
  const { file } = setup(t, 'gemini', process.execPath);
  const dir = tempDir(t, 'zn-more-launchers-proj-');
  fs.writeFileSync(path.join(dir, '.env'), 'API_KEY=sk-test-EXAMPLE0000000000000000\n');
  const ev = { hook_event_name: 'BeforeTool', session_id: 's', cwd: dir, tool_name: 'read_file', tool_input: { file_path: path.join(dir, '.env') } };
  const r = spawnSync(SH, [fwd(file), 'BeforeTool'], { input: JSON.stringify(ev), encoding: 'utf8', env: shEnv({ PATH: process.env.PATH, HOME: '/nonexistent' }) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"decision":\s*"deny"/);
});

test('gemini: uninstall removes the launcher; check reports the Node.js that is gone', { skip: WIN_CHECK }, async (t) => {
  const ctx = setup(t, 'gemini', process.execPath);
  fs.writeFileSync(ctx.file, fs.readFileSync(ctx.file, 'utf8').replace(/^ZN_NODE=.*$/m, "ZN_NODE='" + GONE + "'"));
  const r = await stateOf(t, ctx, 'gemini', tempDir(t, 'zn-more-launchers-bin-'));
  assert.equal(r.state, 'not-protected');
  assert.match(r.problem, /Node\.js \(\/nonexistent\/node-gone\/bin\/node\) is no longer there/);
  assert.equal(r.fix, reinstall('gemini'));
  ctx.adapter.uninstall({ env: ctx.env, home: ctx.home, removeLauncher: true });
  assert.equal(fs.existsSync(ctx.file), false);
});

test('antigravity: user install writes the launcher; without Node.js it answers a deny JSON with the repair step', { skip: needSh }, async (t) => {
  const ctx = setup(t, 'antigravity', GONE);
  assert.ok(fs.existsSync(ctx.file));
  const data = JSON.parse(fs.readFileSync(ctx.adapter.hooksFile({ env: ctx.env, home: ctx.home }), 'utf8'));
  const command = data['zn-gate'].PreToolUse[0].hooks[0].command;
  if (WIN) assert.match(require('../lib/shell-quote').windowsCommandScript(command), / # zn hook antigravity$/, 'Windows runs PowerShell, the sh launcher is only run here by hand');
  else assert.equal(command, ctx.file + " PreToolUse");
  assert.ok(cfg.isOurs(command, 'antigravity'));
  const bin = tempDir(t, 'zn-more-launchers-bin-');
  const r = run(ctx.file, 'PreToolUse', bin);
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out).sort(), ['decision', 'reason']);
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, /npm install -g zn-gate/);
  assert.match(out.reason, winCmdRe(/zn hooks install antigravity/));
  if (WIN) return; // check reads the PowerShell hook entry on Windows, not this launcher
  const state = await stateOf(t, ctx, 'antigravity', bin);
  assert.equal(state.state, 'not-protected');
  assert.match(state.problem, /its hook cannot start/);
  assert.equal(state.fix, reinstall('antigravity'));
});

test('antigravity: a hook that starts and then fails is also a deny JSON; the recorded Node.js runs the real hook', { skip: needSh }, (t) => {
  const broken = path.join(tempDir(t, 'zn-more-launchers-broken-'), 'runner.js');
  fs.writeFileSync(broken, "throw new Error('broken install');\n");
  const home = tempDir(t, 'zn-more-launchers-crash-');
  const env = { HOME: home, ZN_HOME: path.join(home, '.zn'), PATH: process.env.PATH };
  getAdapter('antigravity').install({ env, home, nodePath: process.execPath, runnerPath: broken, mcp: false });
  const file = shLauncher('antigravity', env, home, process.execPath, broken);
  const r = run(file, 'PreToolUse', pathList([tempDir(t, 'zn-more-launchers-bin-'), ...BIN_TAIL]));
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, winCmdRe(/zn-gate check/));
  const ok = setup(t, 'antigravity', process.execPath);
  const call = { toolCall: { name: 'run_command', args: { CommandLine: 'echo hello' } }, workspacePaths: [home] };
  const live = spawnSync(SH, [fwd(ok.file), 'PreToolUse'], { input: JSON.stringify(call), encoding: 'utf8', env: shEnv({ PATH: process.env.PATH, HOME: '/nonexistent' }) });
  assert.equal(live.status, 0, live.stderr);
  assert.deepEqual(JSON.parse(live.stdout), { decision: 'allow' });
});

test('antigravity: the Windows launcher is an encoded PowerShell script that prints the deny JSON and exits 0', (t) => {
  const { windowsCommandScript } = require('../lib/shell-quote');
  const script = launcher.windowsScript('antigravity', 'PreToolUse', 'C:\\Program Files\\nodejs\\node.exe', 'C:\\zn\\lib\\hooks\\runner.js');
  assert.ok(script.endsWith(' # zn hook antigravity'));
  // The answer reads its text from $zr: put the text back to read the JSON it prints.
  const zr = /\$zr='([^']*)'; if \(\$env:COR_ENABLE_PROFILING/.exec(script);
  assert.ok(zr, script);
  const m = /WriteLine\('(\{"decision":"deny".*?\})'\); \[Console\]::Error/.exec(script.split("' + $zr + '").join(zr[1]));
  assert.ok(m, script);
  const out = JSON.parse(m[1]);
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, /zn\.cmd hooks install antigravity/);
  assert.match(out.reason, /npm install -g zn-gate/);
  assert.match(script, /exit 0 # zn hook antigravity$/);
  const home = tempDir(t, 'zn-more-launchers-win-');
  getAdapter('antigravity').install({ home, platform: 'win32', nodePath: 'C:\\Program Files\\nodejs\\node.exe', runnerPath: 'C:\\zn\\lib\\hooks\\runner.js', env: { ZN_HOME: path.join(home, '.zn') } });
  const written = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), 'utf8'))['zn-gate'].PreToolUse[0].hooks[0].command;
  assert.match(written, /^C:\/Windows\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe -NoProfile -NonInteractive -EncodedCommand [A-Za-z0-9+/=]+$/);
  assert.equal(windowsCommandScript(written), script);
  assert.ok(cfg.isOurs(written, 'antigravity'));
});

test('antigravity: uninstall removes the launcher; a project install writes none and wraps `zn hook antigravity` in its own guard', (t) => {
  const { env, home, adapter, file } = setup(t, 'antigravity', process.execPath);
  assert.ok(fs.existsSync(file));
  adapter.uninstall({ env, home, removeLauncher: true });
  assert.equal(fs.existsSync(file), false);
  const proj = tempDir(t, 'zn-more-launchers-proj-');
  adapter.install({ scope: 'project', projectDir: proj, env, home, nodePath: process.execPath, runnerPath: RUNNER });
  assert.equal(fs.existsSync(file), false);
  const data = JSON.parse(fs.readFileSync(path.join(proj, '.agents', 'hooks.json'), 'utf8'));
  const pcmd = data['zn-gate'].PreToolUse[0].hooks[0].command;
  if (WIN) assert.ok(launcher.isProjectWindowsScript(require('../lib/shell-quote').windowsCommandScript(pcmd), 'antigravity'));
  else assert.equal(pcmd, require('../lib/agents/launcher').projectShCommand('antigravity'));
});

test('a hook that starts and then fails is blocked, not passed through, and zn on PATH is not tried after it', { skip: needSh }, (t) => {
  const broken = path.join(tempDir(t, 'zn-more-launchers-broken-'), 'runner.js');
  fs.writeFileSync(broken, "throw new Error('broken install');\n");
  const bin = tempDir(t, 'zn-more-launchers-bin2-');
  const mark = path.join(bin, 'zn-ran');
  putNode(bin);
  fs.writeFileSync(path.join(bin, 'zn'), '#!/bin/sh\ntouch ' + JSON.stringify(mark) + '\nexit 0\n', { mode: 0o755 });
  for (const [id, block, warn] of [['gemini', 'BeforeTool', null], ['cursor', 'beforeShellExecution', 'postToolUse']]) {
    const home = tempDir(t, 'zn-more-launchers-crash-');
    const env = { HOME: home, ZN_HOME: path.join(home, '.zn'), PATH: process.env.PATH };
    getAdapter(id).install({ env, home, nodePath: process.execPath, runnerPath: broken, mcp: false });
    const file = shLauncher(id, env, home, process.execPath, broken);
    const r = run(file, block, pathList([bin, ...BIN_TAIL]));
    assert.equal(r.status, 2, id + ' ' + block + ': ' + r.stderr);
    assert.match(r.stderr, winCmdRe(/its hook failed, so this was blocked.*zn-gate check/));
    assert.equal(fs.existsSync(mark), false, 'zn on PATH must not run after the recorded hook failed');
    if (warn) {
      const w = run(file, warn, pathList([bin, ...BIN_TAIL]));
      assert.equal(w.status, 0);
      assert.match(w.stderr, /its hook failed/);
    }
  }
});

test('windows: cursor and gemini also print their deny JSON, run nothing from the PATH and leave early only on 0 or 2', (t) => {
  const { windowsCommandScript } = require('../lib/shell-quote');
  for (const [id, ev, deny] of [['cursor', 'beforeShellExecution', '"permission":"deny"'], ['gemini', 'BeforeTool', '"decision":"deny"']]) {
    const home = tempDir(t, 'zn-more-launchers-win2-');
    const adapter = getAdapter(id);
    adapter.install({ home, env: { HOME: home, ZN_HOME: path.join(home, '.zn') }, platform: 'win32', nodePath: 'C:\\n\\node.exe', runnerPath: 'C:\\z\\runner.js', mcp: false });
    const data = JSON.parse(fs.readFileSync(adapter.hooksFile({ home, env: { HOME: home } }), 'utf8'));
    const groups = data.hooks[ev];
    const cmd = (groups[0].hooks ? groups[0].hooks[0] : groups[0]).command;
    const s = windowsCommandScript(cmd);
    assert.ok(s.startsWith("$ProgressPreference='SilentlyContinue';"), id);
    assert.ok(s.includes(deny), id + ' deny JSON');
    assert.ok(!s.includes("'zn.cmd'") && !s.includes('function zf(') && !/& zn hook/.test(s), id + ': no zn.cmd from the PATH');
    assert.ok(s.includes('-and (zh)) { $zt=1; '), id + ': the runner is checked before it runs');
    assert.ok(!/exit \$LASTEXITCODE \}/.test(s.replace(/if \(\(\$LASTEXITCODE -eq 0 -and \(zk\)\) -or \$LASTEXITCODE -eq 2\) \{ zx 0 \}/g, '')), id + ' no unconditional exit');
    assert.match(s, /exit 0 # zn hook /, id + ': Cursor and Gemini read the deny JSON only with exit 0');
    assert.ok(s.includes('-eq 2) { zx 0 }'), id + ': the runner refusal is passed on as exit 0');
  }
});

test('windows (real PowerShell): a launcher whose Node.js is gone answers Cursor and Gemini with deny JSON and exit 0', { skip: process.platform !== 'win32' && 'Windows only: runs real PowerShell, which the POSIX run does not start' }, (t) => {
  const { windowsCommandScript } = require('../lib/shell-quote');
  for (const [id, ev, field] of [['cursor', 'beforeShellExecution', 'permission'], ['gemini', 'BeforeTool', 'decision']]) {
    const home = tempDir(t, 'zn-more-launchers-winps-');
    const adapter = getAdapter(id);
    adapter.install({ home, env: { HOME: home, ZN_HOME: path.join(home, '.zn') }, platform: 'win32', nodePath: 'C:\\no-such\\node.exe', runnerPath: 'C:\\no-such\\runner.js', mcp: false });
    const data = JSON.parse(fs.readFileSync(adapter.hooksFile({ home, env: { HOME: home } }), 'utf8'));
    const g = data.hooks[ev][0];
    const cmd = (g.hooks ? g.hooks[0] : g).command;
    // The agent runs the hook command inside its own PowerShell: the nesting that turned exit 2 into 1.
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // PATH without Node.js or zn (so the launcher reaches its own block step), but with PowerShell itself:
    // the hook command starts a nested powershell.exe.
    const winPath = [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), path.dirname(ps)].join(';');
    const r = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], { input: '{}', encoding: 'utf8', env: { ...process.env, PATH: winPath } });
    assert.equal(r.status, 0, id + ': ' + r.stderr);
    const out = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
    assert.equal(out[field], 'deny', id);
    assert.ok(windowsCommandScript(cmd).includes('exit 0 # zn hook ' + id));

    // The recorded Node.js starts, but the runner throws on load: still the deny JSON with exit 0.
    const broken = path.join(tempDir(t, 'zn-more-launchers-winbroken-'), 'runner.js');
    fs.writeFileSync(broken, "throw new Error('broken install');\n");
    const home2 = tempDir(t, 'zn-more-launchers-winps2-');
    adapter.install({ home: home2, env: { HOME: home2, ZN_HOME: path.join(home2, '.zn') }, platform: 'win32', nodePath: process.execPath, runnerPath: broken, mcp: false });
    const data2 = JSON.parse(fs.readFileSync(adapter.hooksFile({ home: home2, env: { HOME: home2 } }), 'utf8'));
    const g2 = data2.hooks[ev][0];
    const cmd2 = (g2.hooks ? g2.hooks[0] : g2).command;
    const r2 = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd2], { input: '{}', encoding: 'utf8', env: { ...process.env, PATH: winPath } });
    assert.equal(r2.status, 0, id + ' (runner throws): ' + r2.stderr);
    assert.equal(JSON.parse(r2.stdout.trim().split(/\r?\n/).pop())[field], 'deny', id + ' (runner throws)');
  }
});
