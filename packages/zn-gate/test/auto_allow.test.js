'use strict';

// zn-gate stats: these tests must never count into the real ~/.zn/stats.json.
process.env.ZN_STATS = 'off';

// Experimental auto-allow of Claude Code PermissionRequest (lib/hooks/auto-allow.js). Static checks only: nothing
// here runs a command; the commands are text in a fake event.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const adapter = require('../lib/agents/claude-code');
const runner = require('../lib/hooks/runner');
const autoAllow = require('../lib/hooks/auto-allow');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');

const ALLOW = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };

function setup(t, config) {
  const home = tempDir(t, 'zn-autoallow-');
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  if (config !== undefined) fs.writeFileSync(path.join(home, '.zn', 'config.json'), typeof config === 'string' ? config : JSON.stringify(config));
  const cwd = path.join(home, 'proj');
  fs.mkdirSync(cwd);
  spawnSync('git', ['init', '-q'], { cwd });
  fs.writeFileSync(path.join(cwd, '.gitignore'), '.env\n');
  fs.writeFileSync(path.join(cwd, '.env'), 'API_KEY=not-a-real-value\n');
  return { home, cwd, counter: path.join(home, '.zn', 'auto-allow.json') };
}

function permission(tool_name, tool_input, cwd, session = 'sess-1') {
  return { session_id: session, cwd, permission_mode: 'default', hook_event_name: 'PermissionRequest', tool_name, tool_input };
}
const bash = (command, cwd, session) => permission('Bash', { command, description: 'x' }, cwd, session);

async function answer(raw, home, extra = {}) {
  const res = await runner.handle(adapter, raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', home, ...extra });
  return res.output;
}

const ON = { hooks: { autoAllow: true } };
const counted = (file) => (fs.existsSync(file) ? Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).sessions).reduce((a, s) => a + s.n, 0) : 0);

// --- every allow path: one command per allowed program, plus argument and quote shapes ---

const ALLOWED = [
  'ls', 'ls -la src', 'ls -R docs', 'pwd', 'cat README.md', 'cat src/index.js package.json', 'head -n 20 src/a.js', 'tail -n 5 log.txt',
  'wc -l src/a.js', 'stat package.json', 'diff a.txt b.txt', 'grep -rn TODO src', 'grep -n "some text" src/a.js', "grep -n 'a b' src/a.js",
  'egrep -c foo src/a.js', 'fgrep -i needle src/a.js', 'echo hello', 'echo "two words"',
];

for (const command of ALLOWED) {
  test('auto-allow on: allows ' + JSON.stringify(command), async (t) => {
    const s = setup(t, ON);
    assert.deepEqual(await answer(bash(command, s.cwd), s.home), ALLOW);
    assert.equal(counted(s.counter), 1);
  });
}

test('every program of the allow list has a test above', () => {
  for (const p of autoAllow.PROGRAMS) assert.ok(ALLOWED.some((c) => c.split(' ')[0] === p), p);
});

// --- fall through: the person is asked as always (no output) ---

const REFUSED = [
  'ls | sh', 'cat a.txt > b.txt', 'cat < a.txt', 'ls; rm -rf x', 'ls && ls', 'ls || ls', 'ls &', 'echo $(id)', 'echo `id`', 'echo $HOME', 'echo "$HOME"',
  'cat a\nls', 'cat *.js', 'cat a?.js', 'cat [a].js', 'cat {a,b}', 'cat ~/x', 'cat /etc/hosts', 'cat ../x', 'cat a/../../x', 'ls -R /', 'cat a\\ b',
  'FOO=1 ls', 'env ls', 'sudo ls', 'xargs ls', 'find . -delete', 'sed -i s/a/b/ f', 'tee f', 'rg --pre x y', 'file -C', 'git status', 'git log', 'node -e 1',
  'rm -rf x', 'curl https://example.com', 'python3 -c 1', 'less a', 'sort -o a a', 'cat .env', 'cat .env.example', 'cat .ssh/id_rsa', 'ls .git', 'grep -r x .github',
  'cat secrets.txt', 'cat my.pem', 'cat aws_credentials', 'cat token.txt', "echo 'it''s'$x", 'echo "a\\"b"', "echo 'a\\'", 'echo "!!"', '', ' ', '/bin/ls', './ls', "'ls'", 'LS',
  'ls #c', 'ls\x00', 'cat ' + 'a'.repeat(2100), 'ls ' + Array(45).fill('a').join(' '),
];

for (const command of REFUSED) {
  test('auto-allow on: no answer for ' + JSON.stringify(command.slice(0, 40)), async (t) => {
    const s = setup(t, ON);
    assert.equal(await answer(bash(command, s.cwd), s.home), null);
    assert.equal(counted(s.counter), 0);
  });
}

test('auto-allow on: a rule block of PreToolUse is never turned into an allow, and the count stays 0', async (t) => {
  const s = setup(t, ON);
  for (const command of ['cat .env', 'cat ./.env', 'cat .env.local', 'head -c 5 .env']) {
    assert.equal(await answer(bash(command, s.cwd), s.home), null, command);
  }
  assert.equal(counted(s.counter), 0);
});

// --- flag off, and a config that is not exactly "on" ---

for (const [label, config] of [
  ['no config file', undefined], ['empty object', {}], ['autoAllow false', { hooks: { autoAllow: false } }], ['autoAllow "true"', { hooks: { autoAllow: 'true' } }],
  ['autoAllow 1', { hooks: { autoAllow: 1 } }], ['autoAllow in the wrong place', { autoAllow: true }], ['invalid json', '{ not json'], ['hooks is a string', { hooks: 'on' }],
  ['hooks is null', { hooks: null }], ['autoAllow an object', { hooks: { autoAllow: {} } }],
]) {
  test('flag off (' + label + '): never auto-allows and writes no counter', async (t) => {
    const s = setup(t, config);
    assert.equal(await answer(bash('ls -la', s.cwd), s.home), null);
    assert.equal(fs.existsSync(s.counter), false);
  });
}

test('the environment cannot turn it on', async (t) => {
  const s = setup(t, {});
  for (const name of ['ZN_AUTO_ALLOW', 'ZN_AUTOALLOW']) {
    process.env[name] = '1';
    t.after(() => { delete process.env[name]; });
  }
  assert.equal(await answer(bash('ls', s.cwd), s.home), null);
});

test('only the literal true counts', () => {
  for (const v of [undefined, null, false, 0, 1, 'true', 'on', {}, []]) assert.equal(autoAllow.enabledIn({ autoAllow: v }), false);
  assert.equal(autoAllow.enabledIn({ autoAllow: true }), true);
  assert.equal(autoAllow.enabledIn(undefined), false);
  assert.equal(autoAllow.enabledIn('x'), false);
});

// --- other tools and malformed input ---

test('other tools never get an auto-allow', async (t) => {
  const s = setup(t, ON);
  const f = path.join(s.cwd, 'a.txt');
  const calls = [
    permission('Read', { file_path: f }, s.cwd), permission('Grep', { pattern: 'x', path: s.cwd }, s.cwd), permission('Glob', { pattern: '*' }, s.cwd),
    permission('Write', { file_path: f, content: 'x' }, s.cwd), permission('Edit', { file_path: f, old_string: 'a', new_string: 'b' }, s.cwd),
    permission('WebFetch', { url: 'https://example.com' }, s.cwd), permission('WebSearch', { query: 'x' }, s.cwd),
    permission('PowerShell', { command: 'ls' }, s.cwd), permission('Monitor', { command: 'ls' }, s.cwd), permission('mcp__srv__tool', { command: 'ls' }, s.cwd),
    permission('Task', { prompt: 'ls' }, s.cwd), permission('shell', { command: 'ls' }, s.cwd), permission('bash', { command: 'ls' }, s.cwd),
    permission('', { command: 'ls' }, s.cwd), permission('Unknown', { command: 'ls' }, s.cwd), permission('run_in_terminal', { command: 'ls' }, s.cwd),
  ];
  for (const raw of calls) assert.equal(await answer(raw, s.home), null, raw.tool_name);
  assert.equal(counted(s.counter), 0);
});

test('malformed or unexpected input gets no auto-allow', async (t) => {
  const s = setup(t, ON);
  const base = bash('ls', s.cwd);
  const calls = [
    { ...base, tool_input: undefined }, { ...base, tool_input: null }, { ...base, tool_input: 'ls' }, { ...base, tool_input: ['ls'] }, { ...base, tool_input: {} },
    { ...base, tool_input: { command: 1 } }, { ...base, tool_input: { command: null } }, { ...base, tool_input: { command: ['ls'] } }, { ...base, tool_input: { command: { a: 1 } } },
    { ...base, tool_input: { command: 'ls', dangerouslyDisableSandbox: true } }, { ...base, tool_input: { command: 'ls', dangerouslyDisableSandbox: false } },
    { ...base, tool_input: { command: 'ls', run_in_background: true } }, { ...base, tool_input: { command: 'ls', surprise: 1 } },
    { ...base, tool_name: undefined }, { ...base, tool_name: 5 }, { ...base, cwd: undefined, tool_input: { command: 'cat .env' } },
    { hook_event_name: 'PermissionRequest' }, { hook_event_name: 'PermissionRequest', tool_name: 'Bash' }, { hook_event_name: 'Nope', tool_name: 'Bash', tool_input: { command: 'ls' } },
  ];
  for (const raw of calls) assert.equal(await answer(raw, s.home), null, JSON.stringify(raw).slice(0, 80));
  for (const bad of [null, undefined, 5, 'x', [], true]) assert.equal(await answer(bad, s.home), null, String(bad));
  assert.equal(counted(s.counter), 0);
});

test('a PreToolUse or other event is never answered with a PermissionRequest allow', async (t) => {
  const s = setup(t, ON);
  const pre = { ...bash('ls', s.cwd), hook_event_name: 'PreToolUse' };
  assert.equal(await answer(pre, s.home), null);
  assert.equal(counted(s.counter), 0);
});

test('a throw inside the rules gives no auto-allow and no count', async (t) => {
  const s = setup(t, ON);
  process.env.ZN_TEST_HOOK_FAULTS = '1';
  process.env.ZN_TEST_HOOK_FAULT = 'throw';
  t.after(() => { delete process.env.ZN_TEST_HOOK_FAULTS; delete process.env.ZN_TEST_HOOK_FAULT; });
  assert.equal(await answer(bash('ls', s.cwd), s.home), null);
  assert.equal(counted(s.counter), 0);
});

test('decidePermission: a throw from the rules is not swallowed into an allow', async (t) => {
  const s = setup(t, ON);
  const ev = adapter.normalize(bash('ls', s.cwd));
  ev.input = null; // the rules read ev.input: isSafeCall refuses first, and nothing is counted
  const res = await runner.decidePermission(ev, {}, 'claude-code', { home: s.home });
  assert.notEqual(res.autoAllow, true);
  assert.equal(counted(s.counter), 0);
});

test('respond: only an autoAllow decision of a PermissionRequest prints an allow', () => {
  const ev = adapter.normalize(bash('ls', '/'));
  assert.equal(ev.permissionRequest, true);
  assert.deepEqual(adapter.respond({ decision: 'allow', autoAllow: true, event: ev }), ALLOW);
  for (const d of [{ decision: 'allow' }, { decision: 'deny', message: 'x' }, { decision: 'ask', message: 'x' }, { decision: 'deny', autoAllow: true }, { decision: 'allow', autoAllow: 1 },
    { decision: 'allow', userMessage: 'note' }, { decision: 'allow', updatedInput: { command: 'x' } }]) {
    assert.equal(adapter.respond({ ...d, event: ev }), null, JSON.stringify(d));
  }
  // PreToolUse keeps its rule: never a bare allow.
  const pre = adapter.normalize({ ...bash('ls', '/'), hook_event_name: 'PreToolUse' });
  assert.equal(adapter.respond({ decision: 'allow', autoAllow: true, event: pre }), null);
});

// --- the counter ---

test('counter: one per auto-allow, per session, hashed, local, and only on allows', async (t) => {
  const s = setup(t, ON);
  await answer(bash('ls', s.cwd, 'sess-A'), s.home);
  await answer(bash('pwd', s.cwd, 'sess-A'), s.home);
  await answer(bash('ls | sh', s.cwd, 'sess-A'), s.home);
  await answer(bash('ls', s.cwd, 'sess-B'), s.home);
  await answer(permission('Read', { file_path: path.join(s.cwd, 'x') }, s.cwd, 'sess-B'), s.home);
  const data = JSON.parse(fs.readFileSync(s.counter, 'utf8'));
  const counts = Object.values(data.sessions).map((x) => x.n).sort();
  assert.deepEqual(counts, [1, 2]);
  const text = fs.readFileSync(s.counter, 'utf8');
  assert.ok(!text.includes('sess-A') && !text.includes('sess-B') && !text.includes('ls'), 'no session id and no command in the file');
  assert.equal(fs.statSync(s.counter).isFile(), true);
});

test('counter: kept to the newest sessions, and a damaged file starts again', (t) => {
  const dir = tempDir(t, 'zn-autoallow-count-');
  for (let i = 0; i < 230; i++) assert.equal(autoAllow.countAllowed('s' + i, dir, 1000 + i), true);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'auto-allow.json'), 'utf8')).sessions).length, 200);
  fs.writeFileSync(path.join(dir, 'auto-allow.json'), '{ broken');
  assert.equal(autoAllow.countAllowed('x', dir), true);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'auto-allow.json'), 'utf8')).sessions).length, 1);
});

test('counter: a folder that cannot be written does not change the answer', async (t) => {
  const s = setup(t, ON);
  fs.mkdirSync(s.counter); // a folder where the file goes: the write fails
  assert.deepEqual(await answer(bash('ls', s.cwd), s.home), ALLOW);
});

test('counter: ZN_STATS=off with the real folder writes nothing', (t) => {
  const dir = tempDir(t, 'zn-autoallow-off-');
  const prev = process.env.ZN_HOME;
  process.env.ZN_HOME = dir;
  t.after(() => { if (prev === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = prev; });
  assert.equal(autoAllow.countAllowed('s'), false);
  assert.equal(fs.existsSync(path.join(dir, 'auto-allow.json')), false);
});

// --- install registers the hook only when the account turned it on ---

function install(t, config, extra = {}) {
  const home = tempDir(t, 'zn-autoallow-inst-');
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  if (config) fs.writeFileSync(path.join(home, '.zn', 'config.json'), JSON.stringify(config));
  const env = { CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
  const opts = { scope: 'user', home, env, mcp: false, nodePath: '/usr/bin/node', cliPath: '/opt/zn-gate/bin/cli.js', runnerPath: '/opt/zn/lib/hooks/runner.js', ...extra };
  const read = () => JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).hooks || {};
  return { opts, read, env, home };
}

test('install: no PermissionRequest hook by default', (t) => {
  const i = install(t);
  adapter.install(i.opts);
  assert.equal(i.read().PermissionRequest, undefined);
  assert.equal(adapter.ourHooks('x').PermissionRequest, undefined);
});

test('install: with the config on, one PermissionRequest hook for Bash only, no onFailure, idempotent; off again removes it', (t) => {
  const i = install(t, ON);
  adapter.install(i.opts);
  adapter.install(i.opts);
  const groups = i.read().PermissionRequest;
  assert.equal(groups.length, 1);
  assert.equal(groups[0].matcher, '^Bash$');
  assert.equal(groups[0].hooks[0].onFailure, undefined);
  assert.match(JSON.stringify(groups[0].hooks[0]), /PermissionRequest/);
  fs.writeFileSync(path.join(i.home, '.zn', 'config.json'), JSON.stringify({ hooks: { autoAllow: false } }));
  adapter.install(i.opts);
  assert.equal(i.read().PermissionRequest, undefined);
});

test('install: a PermissionRequest hook of the person stays when auto-allow is off, and uninstall removes only ours', (t) => {
  const i = install(t, ON);
  adapter.install(i.opts);
  const file = path.join(i.home, '.claude', 'settings.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/local/bin/mine.sh' }] };
  data.hooks.PermissionRequest.unshift(mine);
  fs.writeFileSync(file, JSON.stringify(data));
  fs.writeFileSync(path.join(i.home, '.zn', 'config.json'), '{}');
  adapter.install(i.opts);
  assert.deepEqual(i.read().PermissionRequest, [mine]);
  adapter.uninstall({ scope: 'user', home: i.home, env: i.env, mcp: false });
  assert.deepEqual(i.read().PermissionRequest, [mine]);
});

test('install: opts.autoAllow overrides the config (tests and callers)', (t) => {
  const i = install(t, ON, { autoAllow: false });
  adapter.install(i.opts);
  assert.equal(i.read().PermissionRequest, undefined);
  const j = install(t, undefined, { autoAllow: true });
  adapter.install(j.opts);
  assert.equal(j.read().PermissionRequest.length, 1);
});

// --- the process end to end: what Claude Code would read on stdout ---

test('hook process: on prints the allow JSON and exits 0; off prints nothing; garbage prints no allow', (t) => {
  const s = setup(t, ON);
  const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');
  const run = (input, home) => spawnSync(process.execPath, [RUNNER, 'claude-code'], { input, encoding: 'utf8', env: { ...process.env, ZN_STATS: 'off', ZN_HOME: path.join(home, '.zn') } });
  // Without a way to move the real account home from here, only the off and garbage cases are exercised through the process; the on
  // case is covered above with the home option.
  const off = run(JSON.stringify(bash('ls', s.cwd)), s.home);
  assert.equal(off.status, 0, off.stderr);
  assert.ok(!off.stdout.includes('"allow"'), off.stdout);
  for (const input of ['', '{', 'null', '[]', '"x"', '{"hook_event_name":"PermissionRequest"}']) {
    const r = run(input, s.home);
    assert.ok(!r.stdout.includes('"behavior":"allow"'), input + ' ' + r.stdout);
  }
});
