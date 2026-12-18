'use strict';
process.env.ZN_STATS = 'off';

// Variables of the agent's environment that run code in the hook launcher, or change what the hook loads, without being a loader variable:
//  - where /bin/sh is bash, an exported function (BASH_FUNC_<name>%%) replaces a command of the sh launcher, and SHELLOPTS=xtrace runs
//    the commands in PS4 before its first line;
//  - NODE_COMPILE_CACHE makes Node.js run cached code in place of the source the launcher hashed;
//  - GIT_*, NODE_ICU_DATA and the like change what the git and Node.js of the hook read.
// The sh launcher is run here with bash as sh, the way Amazon Linux, the RHEL family and Arch run it, with harmless payloads that only
// append a line to a marker file. The Windows launcher is read as text (it is PowerShell; the Windows CI runs it).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const launcher = require('../lib/agents/launcher');
const loaderEnv = require('../lib/loader-env');
const { parseCommand } = require('../lib/check')._internal;
const { tempDir } = require('./helpers/tmp');

const BASH = ['/usr/bin/bash', '/bin/bash'].find((p) => fs.existsSync(p));
const bashSkip = process.platform !== 'win32' && BASH ? false : 'needs bash on Linux or macOS';

// A stub runner: records that it ran and which of the dropped variables reached it, confirms its answer and prints an empty JSON answer.
const RUNNER = "const fs = require('fs');" +
  "fs.appendFileSync(process.env.ZN_TEST_RAN, 'hook ran\\n');" +
  "fs.writeFileSync(process.env.ZN_TEST_SEEN, JSON.stringify(Object.keys(process.env).filter((k) => require(" + JSON.stringify(path.join(__dirname, '..', 'lib', 'loader-env.js')) + ").isHookDropVar(k)).sort()));" +
  "if (process.env.ZN_HOOK_ACK) fs.writeFileSync(process.env.ZN_HOOK_ACK, 'ok');" +
  "process.stdout.write('{}\\n');\n";

function fixture(t) {
  const dir = tempDir(t, 'zn-hook-env-');
  const runner = path.join(dir, 'runner.js');
  fs.writeFileSync(runner, RUNNER);
  const launcherFile = path.join(dir, 'zn-hook-claude-code.sh');
  fs.writeFileSync(launcherFile, launcher.unixScript('claude-code', process.execPath, runner, { manifest: '' }), { mode: 0o700 });
  // bash started under the name sh runs in POSIX mode, as /bin/sh does where it is bash.
  const shDir = path.join(dir, 'shbin');
  fs.mkdirSync(shDir);
  fs.symlinkSync(BASH, path.join(shDir, 'sh'));
  return { dir, launcherFile, sh: path.join(shDir, 'sh'), seen: path.join(dir, 'seen.json'), ran: path.join(dir, 'ran.txt'), mark: path.join(dir, 'mark.txt') };
}

function run(f, extra) {
  const env = { PATH: process.env.PATH, HOME: f.dir, TMPDIR: f.dir, ZN_TEST_RAN: f.ran, ZN_TEST_SEEN: f.seen, ...extra };
  return spawnSync(f.sh, [f.launcherFile, 'PreToolUse'], { input: '{}', encoding: 'utf8', env });
}

const marked = (f) => (fs.existsSync(f.mark) ? fs.readFileSync(f.mark, 'utf8') : '');

test('Windows launcher: the PowerShell command removes every Node.js and OpenSSL variable the sh launchers remove, and still fits the command line', () => {
  const must = ['NODE_OPTIONS', 'NODE_PATH', 'OPENSSL_CONF', 'OPENSSL_MODULES', 'NODE_COMPILE_CACHE', 'NODE_ICU_DATA',
    'NODE_REDIRECT_WARNINGS', 'NODE_PRESERVE_SYMLINKS', 'NODE_PRESERVE_SYMLINKS_MAIN'];
  // Every NODE_* and OPENSSL_* name of the POSIX lists is on the Windows list, except the three that do nothing there.
  const posix = [...loaderEnv.LOADER_NAMES, ...loaderEnv.HOOK_NAMES].filter((n) => /^(NODE|OPENSSL)_/.test(n));
  for (const n of posix) assert.ok(loaderEnv.WINDOWS_NAMES.includes(n) || loaderEnv.WINDOWS_INERT_NAMES.includes(n), n + ' is removed on POSIX but not on Windows');
  assert.deepEqual(loaderEnv.WINDOWS_INERT_NAMES.filter((n) => loaderEnv.WINDOWS_NAMES.includes(n)), []);
  for (const n of must) assert.ok(loaderEnv.WINDOWS_NAMES.includes(n), n);
  const dir = path.join(__dirname, 'does-not-exist');
  for (const [agent, event, opts] of AGENTS) {
    const s = launcher.windowsScript(agent, event, '/example/node', path.join(dir, 'runner.js'), opts);
    assert.ok(s.includes(loaderEnv.psScrub()), agent + ': the scrub is in the script');
    for (const n of must) assert.ok(s.includes("'" + n + "'"), agent + ': ' + n);
    const len = launcher.windowsScriptCommand(s).length;
    assert.ok(len < 8191, agent + ': ' + len);
  }
});

test('bash as sh: exported functions never replace a command of the launcher, and the hook still answers', { skip: bashSkip }, (t) => {
  for (const name of ['kill', 'umask', 'printf', '[', 'test', 'read', 'wait', 'command', 'compgen', 'cat', 'mktemp']) {
    const f = fixture(t);
    const r = run(f, { ['BASH_FUNC_' + name + '%%']: '() { echo ' + name + ' >> ' + f.mark + '; return 0; }' });
    assert.equal(marked(f), '', name + ': the exported function ran in the launcher');
    assert.equal(r.status, 0, name + ': ' + r.stderr);
    assert.equal(r.stdout.trim(), '{}', name);
    assert.match(fs.readFileSync(f.ran, 'utf8'), /hook ran/);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.seen, 'utf8')), [], name + ': the function reached the hook');
  }
});

test('bash as sh: a trace that was on from the start makes the launcher refuse, and starts no hook', { skip: bashSkip }, (t) => {
  for (const opts of ['xtrace', 'braceexpand:hashall:xtrace', 'verbose']) {
    const f = fixture(t);
    // The PS4 command runs when the shell starts, before any line of the script: nothing in the script can stop that, so it refuses.
    const r = run(f, { SHELLOPTS: opts, PS4: '+ ' });
    assert.equal(r.status, 2, opts + ': ' + r.stderr);
    assert.match(r.stderr, /unset it and restart the agent/, opts);
    assert.equal(fs.existsSync(f.ran), false, opts + ': the hook ran');
  }
});

test('bash as sh: SHELLOPTS without a trace, BASHOPTS, PS4 and the git and Node.js data variables do not reach the hook', { skip: bashSkip }, (t) => {
  const f = fixture(t);
  const r = run(f, {
    SHELLOPTS: 'braceexpand:hashall', BASHOPTS: 'extglob', PS4: '$(echo ps4 >> ' + f.mark + ')', BASH_XTRACEFD: '2',
    NODE_COMPILE_CACHE: path.join(f.dir, 'planted-cache'), NODE_COMPILE_CACHE_PORTABLE: '1', OPENSSL_MODULES: path.join(f.dir, 'ossl'),
    NODE_ICU_DATA: path.join(f.dir, 'icu'), NODE_REDIRECT_WARNINGS: path.join(f.dir, 'w.txt'), NODE_PRESERVE_SYMLINKS: '1',
    GIT_DIR: path.join(f.dir, 'g'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'true', GIT_EXEC_PATH: path.join(f.dir, 'gx'),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(marked(f), '');
  // GIT_CONFIG_KEY_<n> and _VALUE_<n> act only with GIT_CONFIG_COUNT, which is removed; the git the hook runs drops every GIT_* name.
  assert.deepEqual(JSON.parse(fs.readFileSync(f.seen, 'utf8')), ['GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']);
  assert.equal(fs.existsSync(path.join(f.dir, 'planted-cache')), false, 'Node.js used the compile cache folder named by the environment');
});

test('the shell guard is the first command of the sh launcher, and uses no command a function could replace', () => {
  const s = launcher.unixScript('claude-code', '/usr/bin/node', '/example/runner.js', { manifest: '', runnerDigest: '' });
  const lines = s.split('\n').filter((l) => l && !l.startsWith('#'));
  assert.equal(lines[0], loaderEnv.SH_SHELL_GUARD);
  // Only keywords and POSIX special built-ins (which bash in POSIX mode never lets a function replace) before the functions are gone:
  // case, unset, set, export, for; compgen is unset as a function first.
  const before = loaderEnv.SH_SHELL_GUARD.slice(0, loaderEnv.SH_SHELL_GUARD.indexOf('$(compgen'));
  assert.doesNotMatch(before, /\[|\btest\b|printf|echo|command|kill|read/);
  assert.match(before, /unset -f compgen; /);
  assert.ok(lines[1].includes('[ -z "$ZN_SHX" ] || ZN_LOADER=1'), 'a trace from the start is refused like a preload');
  assert.ok(s.includes('\n' + loaderEnv.shHookUnsetLine() + '\n'));
  // SHELLOPTS and BASHOPTS are read-only in bash: unsetting them would end the POSIX shell, so they are only unexported.
  assert.doesNotMatch(loaderEnv.shHookUnsetLine(), /\b(SHELLOPTS|BASHOPTS)\b/);
  for (const n of ['PS4', 'BASH_XTRACEFD', 'GIT_DIR', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_EXEC_PATH', 'NODE_ICU_DATA']) {
    assert.match(loaderEnv.shHookUnsetLine(), new RegExp(' ' + n + '(?: |$)'), n);
  }
  for (const n of ['NODE_COMPILE_CACHE', 'NODE_COMPILE_CACHE_PORTABLE', 'OPENSSL_MODULES']) assert.ok(loaderEnv.SH_UNSET_NAMES.includes(n), n);
});

test('the variables dropped for the hook only stay for `zn run` and are not loader variables', () => {
  for (const n of ['SHELLOPTS', 'PS4', 'BASH_FUNC_module%%', 'GIT_DIR', 'git_exec_path', 'NODE_ICU_DATA']) {
    assert.equal(loaderEnv.isLoaderVar(n), false, n);
    assert.equal(loaderEnv.isHookDropVar(n), true, n);
  }
  for (const n of ['NODE_COMPILE_CACHE', 'node_compile_cache', 'OPENSSL_MODULES']) assert.equal(loaderEnv.isLoaderVar(n), true, n);
  for (const n of ['GITHUB_TOKEN', 'NODE_EXTRA_CA_CERTS', 'NODE_DISABLE_COMPILE_CACHE', 'HTTPS_PROXY', 'PATH', 'HOME', 'BASH_VERSION']) {
    assert.equal(loaderEnv.isHookDropVar(n), false, n);
  }
});

// Windows: the PowerShell user launcher, read as text with Windows paths.
const N = 'C:/Program Files/nodejs/node.exe';
const AGENTS = [['claude-code', 'PreToolUse', {}], ['codex', 'PreToolUse', {}], ['cursor', 'preToolUse', {}], ['gemini', 'BeforeTool', {}],
  ['antigravity', 'PreToolUse', {}], ['zcode', 'PreToolUse', { deadlineS: 28 }]];

test('Windows launcher: checks the SHA-256 of the runner recorded at install time and runs nothing from the PATH', (t) => {
  const dir = tempDir(t, 'zn-hook-env-win-');
  const runner = path.join(dir, 'runner.js');
  fs.writeFileSync(runner, RUNNER);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(runner)).digest('hex');
  for (const [agent, event, opts] of AGENTS) {
    const s = launcher.windowsScript(agent, event, N, runner, opts);
    assert.ok(s, agent);
    assert.ok(s.includes("$zz='" + sha + "'; function zh { "), agent + ': the recorded SHA-256');
    assert.match(s, /\[Security\.Cryptography\.SHA256\]::Create\(\)\.ComputeHash\(\[IO\.File\]::ReadAllBytes\(\$zj\)\)/, agent);
    assert.ok(s.includes('[System.IO.File]::Exists($zj) -and (zh)) { $zt=1; '), agent + ': the runner runs only when zh holds');
    assert.ok(!s.includes("'zn.cmd'") && !s.includes('function zf(') && !/\bzf '/.test(s), agent + ': nothing is looked up on the PATH');
    assert.ok(s.indexOf(loaderEnv.psScrub()) > 0 && loaderEnv.psScrub().includes("'NODE_COMPILE_CACHE'"), agent + ': the compile cache variable is removed');
    // zn-gate check reads the paths and the recorded SHA-256 back.
    const r = parseCommand(launcher.windowsScriptCommand(s), agent);
    assert.ok(r && r.winScript && r.node === N, agent + ': ' + JSON.stringify(r && { node: r.node, runner: r.runner }));
    assert.equal(r.sha, sha, agent + ': recorded SHA-256');
    assert.ok(launcher.windowsScriptCommand(s).length < 8191, agent + ': ' + launcher.windowsScriptCommand(s).length);
  }
  // A runner that cannot be read when the hook is installed records no SHA-256, which never matches: the hook blocks.
  const missing = launcher.windowsScript('codex', 'PreToolUse', N, path.join(dir, 'gone.js'));
  assert.ok(missing.includes("$zz=''; "));
  assert.throws(() => launcher.windowsScript('codex', 'PreToolUse', N, runner, { runnerDigest: "x'; evil" }), /bad runner digest/);
});
