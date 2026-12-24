'use strict';

process.env.ZN_STATS = 'off';

// A tool result is masked without the rules of the hooks, so a hook that only masks does not load them. An edited or missing rules file
// still stops the call, and a call that names many files looks up the protected folders once.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { tempDir } = require('./helpers/tmp');

const PKG = path.join(__dirname, '..');
const { RULE_FILES, LATE_FILES } = require('../lib/hooks/runner');

function loadedBy(t, agent, event) {
  const dir = tempDir(t, 'zn-rules-late-');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const out = path.join(dir, 'mods.json');
  const preload = path.join(dir, 'probe.js');
  fs.writeFileSync(preload, "process.on('exit', () => require('fs').writeFileSync(process.env.ZN_TEST_PROBE, JSON.stringify([Object.keys(require.cache), process.moduleLoadList])));");
  const env = { ...process.env, ZN_HOME: path.join(home, '.zn'), HOME: home, USERPROFILE: home, ZN_STATS: 'off', ZN_KEYCHAIN_BACKEND: 'passphrase', ZN_TEST_PROBE: out };
  // The second call of a session: the first one also sets its files up.
  const call = () => spawnSync(process.execPath, ['-r', preload, path.join(PKG, 'lib', 'hooks', 'runner.js'), agent], { input: JSON.stringify({ session_id: 's1', cwd: home, tool_use_id: 't', ...event }), env, cwd: home, encoding: 'utf8', timeout: 60000 });
  call();
  const r = call();
  const [files, builtins] = JSON.parse(fs.readFileSync(out, 'utf8'));
  return { r, builtins, files: files.map((f) => path.relative(fs.realpathSync(path.join(PKG, 'lib')), f).split(path.sep).join('/')) };
}
const POST = { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: { stdout: 'a.txt\n', stderr: '', interrupted: false } };
const PRE = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } };

test('a tool result with nothing to hide loads neither the rules nor crypto', (t) => {
  const { r, files, builtins } = loadedBy(t, 'claude-code', POST);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(files.filter((f) => /^hooks\/policy|^destructive/.test(f)), []);
  // On Windows the vault listens on a pipe whose name is a hash of the home folder, so asking it for the team settings loads crypto there.
  if (process.platform !== 'win32') assert.deepEqual(builtins.filter((m) => m === 'NativeModule crypto'), []);
});

test('an ordinary command loads the rules and none of the modules that only some calls need', (t) => {
  const { r, files, builtins } = loadedBy(t, 'claude-code', PRE);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(files.includes('hooks/policy.js'));
  assert.deepEqual(files.filter((f) => LATE_FILES.includes(f)), []);
  assert.deepEqual(builtins.filter((m) => m === 'NativeModule crypto' || m === 'NativeModule child_process'), []);
});

test('the results of Codex are judged with the rules', (t) => {
  assert.ok(loadedBy(t, 'codex', POST).files.includes('hooks/policy.js'));
});

test('the rules files every call checks are the files a require of policy.js loads', () => {
  const lib = fs.realpathSync(path.join(PKG, 'lib'));
  const code = "const p=require('path');const lib=process.argv[1];const b=new Set(Object.keys(require.cache));require(p.join(lib,'hooks','policy.js'));" +
    "process.stdout.write(JSON.stringify(Object.keys(require.cache).filter((k)=>!b.has(k)&&k.endsWith('.js')).map((k)=>p.relative(lib,k).split(p.sep).join('/')).sort()))";
  const r = spawnSync(process.execPath, ['-e', code, lib], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([...RULE_FILES].sort(), JSON.parse(r.stdout));
  for (const f of LATE_FILES) assert.ok(fs.existsSync(path.join(lib, f)), f);
});

test('without a rules file every call is refused, also when the settings let calls pass without the engine', (t) => {
  const base = tempDir(t, 'zn-rules-gone-');
  const pkg = path.join(base, 'pkg');
  for (const n of ['lib', 'package.json']) fs.cpSync(path.join(PKG, n), path.join(pkg, n), { recursive: true });
  fs.rmSync(path.join(pkg, 'lib', 'hooks', 'policy-commands.js'));
  const home = path.join(base, 'home');
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  fs.writeFileSync(path.join(home, '.zn', 'config.json'), JSON.stringify({ hooks: { whenUnavailable: 'allow' } }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: path.join(home, '.zn') };
  const run = (agent, event) => spawnSync(process.execPath, [path.join(pkg, 'lib', 'hooks', 'runner.js'), agent], { input: JSON.stringify({ session_id: 's1', cwd: home, tool_use_id: 't', ...event }), env, cwd: home, encoding: 'utf8', timeout: 60000 });
  for (const agent of ['claude-code', 'codex']) {
    const r = run(agent, PRE);
    assert.equal(r.status, 2, agent + r.stdout + r.stderr);
    assert.match(r.stderr, /was blocked/);
  }
  assert.equal(run('codex', POST).status, 2);
  // The end of an answer is never turned into a block: the agent would keep going.
  const stop = run('claude-code', { hook_event_name: 'Stop', last_assistant_message: 'done' });
  assert.equal(stop.status, 0);
  assert.match(stop.stdout, /could not check the last answer/);
});

test('a call that names many files looks up the protected folders once', () => {
  const policy = require('../lib/hooks/policy');
  const opts = policy.withContext({ cwd: '/srv/app', home: '/home/example', env: {} });
  const real = fs.realpathSync;
  let calls = 0;
  fs.realpathSync = function (...a) { calls++; return real.apply(this, a); };
  try { for (let i = 0; i < 20; i++) policy.readDenial('src/f' + i, opts); } finally { fs.realpathSync = real; }
  assert.ok(calls < 200, String(calls));
  assert.notEqual(policy.readDenial('~/.zn/vault.age', opts), null);
  assert.notEqual(policy.readDenial('/home/example/.ssh/id_rsa', opts), null);
});
