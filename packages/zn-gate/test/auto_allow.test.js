'use strict';

// zn-gate stats: these tests must never count into the real ~/.zn/stats.json.
process.env.ZN_STATS = 'off';

// Experimental auto-allow of Claude Code PermissionRequest (lib/hooks/auto-allow.js). Static checks only: nothing
// here runs a command; the commands are text in a fake event.

const nodeTest = require('node:test');
// Auto-allow matches programs only by /bin/<name> or /usr/bin/<name>, which Windows does not have: there it never allows. The suite is
// skipped on Windows except the last test, which checks that refusal.
const ON_WINDOWS = process.platform === 'win32';
const test = (name, fn) => nodeTest(name, { skip: ON_WINDOWS && 'auto-allow is not supported on Windows (no /bin or /usr/bin)' }, fn);
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const adapter = require('../lib/agents/claude-code');
const runner = require('../lib/hooks/runner');
const autoAllow = require('../lib/hooks/auto-allow');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');

const ALLOW = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };

// The counter honours ZN_STATS=off (set above for the whole file), so a test that counts turns it on and points ZN_HOME at its own
// folder, then puts both back.
function setup(t, config) {
  const home = tempDir(t, 'zn-autoallow-');
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  const prevHome = process.env.ZN_HOME;
  process.env.ZN_STATS = 'on';
  process.env.ZN_HOME = path.join(home, '.zn');
  t.after(() => {
    process.env.ZN_STATS = 'off';
    if (prevHome === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = prevHome;
  });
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
// The program is allowed only by its full system path (see the module header). The tests write the bare name and this puts the path
// in front; bashRaw sends the command as written.
const BIN = fs.existsSync('/usr/bin/ls') ? '/usr/bin/' : '/bin/';
// macOS keeps ls, cat, pwd and echo in /bin but head, tail, wc, stat, diff and grep in /usr/bin: take the folder where the program really is.
const binOf = (name) => [BIN, '/usr/bin/', '/bin/'].find((d) => fs.existsSync(d + name)) || BIN;
const absolute = (command) => command.replace(/^(ls|pwd|cat|head|tail|wc|stat|diff|grep|egrep|fgrep|echo)(?=[ \t]|$)/, (_, name) => binOf(name) + name);
const bashRaw = (command, cwd, session) => permission('Bash', { command, description: 'x' }, cwd, session);
const bash = (command, cwd, session) => bashRaw(absolute(command), cwd, session);

async function answer(raw, home, extra = {}) {
  const res = await runner.handle(adapter, raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', home, ...extra });
  return res.output;
}

const ON = { hooks: { autoAllow: true } };
const counted = (file) => (fs.existsSync(file) ? Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).sessions).reduce((a, s) => a + s.n, 0) : 0);

// --- every allow path: one command per allowed program, plus argument and quote shapes ---

const ALLOWED = [
  'ls', 'ls -l src', 'pwd', 'cat README.md', 'cat src/index.js package.json', 'head -n 20 src/a.js', 'tail -n 5 log.txt',
  'wc -l src/a.js', 'stat package.json', 'diff a.txt b.txt', 'grep -n TODO src/a.js', 'grep -A2 -m5 TODO src/a.js', 'tail -n +5 log.txt', 'head -5 a.txt', 'grep -n "some text" src/a.js', "grep -n 'a b' src/a.js",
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
  'cat secrets.txt', 'cat my.pem', 'cat aws_credentials', 'cat token.txt', "echo 'it''s'$x", 'echo "a\\"b"', "echo 'a\\'", 'echo "!!"', '', ' ', '/usr/local/bin/ls', '/tmp/ls', '/bin/ls/x', '/bin/../bin/ls', '/bin/nosuchprogram', './ls', 'bin/ls', "'ls'", 'LS',
  'ls #c', 'ls\x00',
  // an option with a path glued to it, or an option that takes a file
  'grep -f/etc/passwd x', 'grep -f/etc/passwd x src/a.js', 'grep --file=/var/lib/x pat src/a.js', 'grep --file=notes.txt pat src/a.js', 'grep -f notes.txt pat src/a.js', 'grep -e x src/a.js',
  'diff --from-file=/etc/hosts a', 'diff --from-file=a.txt b.txt c.txt', 'diff --to-file=/etc/hosts a', 'wc --files0-from=/etc/x', 'wc --files0-from=list.txt', 'cat -A/etc/passwd', 'head -n/etc/passwd a',
  'head -n ~ a', 'grep -m/x pat a', 'ls -I/etc', 'ls --ignore=/etc', 'grep --exclude-from=/etc/x pat a', 'cat --foo a', 'cat -Z a', 'grep -P x a', 'cat -- a', 'grep -- x a',
  // recursive reads
  'grep -r KEY .', 'grep -rn API_KEY .', 'grep -R . .', 'grep -R x src', 'grep -rn TODO src', 'grep --recursive x src', 'grep --dereference-recursive x src', 'grep -d recurse x src', 'grep --directories=recurse x src',
  'egrep -r x src', 'fgrep -R x src', 'ls -R', 'ls -R docs', 'ls --recursive', 'diff -r a b', 'diff --recursive a b', 'rg x', 'find .', 'tree', 'du -a',
  // follow a growing file, or read standard input
  'tail -f log.txt', 'tail -F log.txt', 'tail --follow log.txt', 'tail --follow=name log.txt', 'tail -fn5 log.txt', 'tail -n 5', 'tail', 'head', 'cat', 'cat -n', 'grep x', 'grep -n x', 'grep -A 3 x', 'egrep x', 'wc -l', 'wc',
  'diff a.txt', 'diff - a.txt', 'cat -', 'grep x -', 'stat',
  // stat options whose arity differs between GNU and BSD
  'stat -f a.txt', 'stat -t a.txt', 'stat -c %n a.txt', 'stat --format=%n a.txt', 'stat --printf=%n a.txt', 'stat -f %N a.txt', 'stat --terse a.txt', 'stat --file-system a.txt', 'cat ' + 'a'.repeat(2100), 'ls ' + Array(45).fill('a').join(' '),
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
    assert.equal(await answer(bash('ls -l', s.cwd), s.home), null);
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
  const policy = require('../lib/hooks/policy');
  const ev = adapter.normalize(bash('ls', s.cwd));
  // The call itself is fine and is a safe one: only the rules fail.
  assert.equal(autoAllow.isSafeCall(ev), true);
  const original = policy.bashDenial;
  policy.bashDenial = () => { throw new Error('rules failed'); };
  t.after(() => { policy.bashDenial = original; });
  let res = null;
  let threw = false;
  try { res = await runner.decidePermission(ev, {}, 'claude-code', { home: s.home, engine: fakeEngine, vault: createFakeVault() }); } catch (_) { threw = true; }
  assert.ok(threw || !res || res.autoAllow !== true, 'a throw must never become an auto-allow');
  assert.equal(counted(s.counter), 0);
  // End to end: no answer at all, so Claude Code asks.
  assert.equal(await answer(bash('ls', s.cwd), s.home), null);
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
  process.env.ZN_STATS = 'on';
  t.after(() => { process.env.ZN_STATS = 'off'; });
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

test('counter: ZN_STATS=off writes nothing, also when the folder is given', (t) => {
  const dir = tempDir(t, 'zn-autoallow-off-given-');
  assert.equal(process.env.ZN_STATS, 'off');
  assert.equal(autoAllow.countAllowed('s', dir), false);
  assert.equal(fs.existsSync(path.join(dir, 'auto-allow.json')), false);
});

test('counter: ZN_STATS=off with a home option, through the hook, writes nothing but still allows', async (t) => {
  const s = setup(t, ON);
  process.env.ZN_STATS = 'off';
  assert.deepEqual(await answer(bash('ls', s.cwd), s.home), ALLOW);
  assert.equal(fs.existsSync(s.counter), false);
});

test('counter: ZN_STATS=off with the real folder writes nothing', (t) => {
  const dir = tempDir(t, 'zn-autoallow-off-');
  const prev = process.env.ZN_HOME;
  process.env.ZN_HOME = dir;
  t.after(() => { if (prev === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = prev; });
  assert.equal(autoAllow.countAllowed('s'), false);
  assert.equal(fs.existsSync(path.join(dir, 'auto-allow.json')), false);
});

// --- recursive reads, symlinks, PATH ---

test('a hidden fake secret is not reached by a recursive search from the project root', async (t) => {
  const s = setup(t, ON);
  fs.mkdirSync(path.join(s.cwd, 'src'));
  fs.writeFileSync(path.join(s.cwd, 'src', 'a.js'), 'x\n');
  for (const command of ['grep -R API_KEY .', 'grep -rn API_KEY .', 'grep -r API_KEY', 'grep -R x src', 'ls -R', 'grep --directories=recurse API_KEY .']) {
    assert.equal(await answer(bash(command, s.cwd), s.home), null, command);
  }
  // A search of a named file of the project is still fine.
  assert.deepEqual(await answer(bash('grep -n x src/a.js', s.cwd), s.home), ALLOW);
  assert.equal(counted(s.counter), 1);
});

test('a folder, a fifo or a device as a file operand gets no auto-allow, while ls of a folder stays fine', async (t) => {
  const s = setup(t, ON);
  fs.mkdirSync(path.join(s.cwd, 'sub'));
  fs.writeFileSync(path.join(s.cwd, 'sub', 'a.txt'), 'x\n');
  fs.writeFileSync(path.join(s.cwd, 'a.txt'), 'x\n');
  fs.writeFileSync(path.join(s.cwd, 'b.txt'), 'x\n');
  const refused = ['diff . sub', 'diff a.txt sub/', 'diff a.txt sub', 'diff sub sub', 'cat .', 'cat sub', 'cat sub/', 'wc -l sub', 'wc .', 'head sub', 'tail sub', 'stat .', 'grep x .', 'grep x sub', 'cat /dev/null'];
  if (spawnSync('mkfifo', [path.join(s.cwd, 'pipe')]).status === 0) refused.push('cat pipe', 'diff a.txt pipe', 'wc -c pipe');
  for (const command of refused) assert.equal(await answer(bash(command, s.cwd), s.home), null, command);
  assert.deepEqual(await answer(bash('ls sub', s.cwd), s.home), ALLOW);
  assert.deepEqual(await answer(bash('diff a.txt b.txt', s.cwd), s.home), ALLOW);
});

test('a symlink that leads out of the project, or to a secret, gets no auto-allow', async (t) => {
  const s = setup(t, ON);
  const outside = path.join(s.home, 'outside.txt');
  fs.writeFileSync(outside, 'not-a-real-value\n');
  fs.mkdirSync(path.join(s.home, 'outdir'));
  fs.writeFileSync(path.join(s.cwd, 'real.txt'), 'ok\n');
  try {
    fs.symlinkSync(outside, path.join(s.cwd, 'link.txt'));
    fs.symlinkSync(path.join(s.home, 'outdir'), path.join(s.cwd, 'linkdir'));
    fs.symlinkSync(path.join(s.cwd, '.env'), path.join(s.cwd, 'innocent.txt'));
    fs.symlinkSync(path.join(s.cwd, 'real.txt'), path.join(s.cwd, 'fine.txt'));
  } catch (e) { t.skip('symlinks are not available: ' + e.code); return; }
  for (const command of ['cat link.txt', 'head link.txt', 'grep x link.txt', 'ls linkdir', 'ls -l linkdir', 'cat innocent.txt', 'grep API innocent.txt', 'wc -l link.txt', 'diff real.txt link.txt']) {
    assert.equal(await answer(bash(command, s.cwd), s.home), null, command);
  }
  assert.deepEqual(await answer(bash('cat fine.txt', s.cwd), s.home), ALLOW);
});

test('a bare program name gets no auto-allow, whatever the hook can see of PATH', async (t) => {
  const s = setup(t, ON);
  for (const command of ['ls', 'ls -l', 'pwd', 'cat README.md', 'grep -n x a.js', 'echo hello', 'diff a b', 'stat a', 'head a', 'tail a', 'wc a', 'egrep x a', 'fgrep x a']) {
    assert.equal(await answer(bashRaw(command, s.cwd), s.home), null, command);
  }
  assert.equal(counted(s.counter), 0);
});

test('a full system path is allowed, with any PATH, and a program in the project cannot take its place (nothing is run)', async (t) => {
  const s = setup(t, ON);
  fs.mkdirSync(path.join(s.cwd, 'bin'));
  fs.writeFileSync(path.join(s.cwd, 'bin', 'ls'), 'not executed\n'); // never executed
  const prev = process.env.PATH;
  t.after(() => { process.env.PATH = prev; });
  for (const PATH of [prev, path.join(s.cwd, 'bin') + path.delimiter + prev, '.' + path.delimiter + prev, '']) {
    process.env.PATH = PATH;
    assert.deepEqual(await answer(bashRaw(BIN + 'ls', s.cwd), s.home), ALLOW, 'PATH=' + PATH);
  }
  for (const command of [path.join(s.cwd, 'bin', 'ls'), './bin/ls', 'bin/ls', path.join(s.cwd, 'bin', 'ls') + ' -la']) {
    assert.equal(await answer(bashRaw(command, s.cwd), s.home), null, command);
  }
  // A project folder that is itself /usr/bin or /bin has no say: the program must stay outside the project.
  const ev = adapter.normalize(bashRaw(BIN + 'ls', BIN.slice(0, -1)));
  assert.equal(autoAllow.isSafeCall(ev), false);
});

test('counter: the same account folder as the config, not the one ZN_HOME names', async (t) => {
  const s = setup(t, ON);
  const account = path.join(s.home, 'account');
  const other = path.join(s.home, 'other');
  fs.mkdirSync(path.join(account, '.zn'), { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(account, '.zn', 'config.json'), JSON.stringify(ON));
  const stats = require('../lib/stats');
  stats._useRealHome(() => account);
  t.after(() => stats._useRealHome(null));
  process.env.ZN_HOME = other;
  // No home option: the config and the counter both come from the account folder.
  const res = await runner.handle(adapter, bash('ls', s.cwd), { engine: fakeEngine, vault: createFakeVault(), failMode: 'open' });
  assert.deepEqual(res.output, ALLOW);
  assert.equal(counted(path.join(account, '.zn', 'auto-allow.json')), 1);
  assert.equal(fs.existsSync(path.join(other, 'auto-allow.json')), false);
  assert.equal(autoAllow.znFolder(), path.join(account, '.zn'));
  assert.equal(autoAllow.znFolder('/h'), path.join('/h', '.zn'));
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

nodeTest('Windows: auto-allow never answers, even with the flag on and a program path', { skip: !ON_WINDOWS && 'Windows only' }, async (t) => {
  const s = setup(t, ON);
  for (const command of ['/usr/bin/ls', '/bin/ls', '/usr/bin/cat README.md', 'ls']) {
    assert.equal(await answer(bashRaw(command, s.cwd), s.home), null, command);
  }
  assert.equal(counted(s.counter), 0);
});

// Evidence: every auto-allowed call is one record of the evidence log, and nothing else from auto-allow is.
const evidenceLines = (s) => {
  const f = path.join(s.home, '.zn', 'evidence.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

test('evidence: an allowed call writes exactly one record with tool, command, rule, time and project', async (t) => {
  const s = setup(t, ON);
  const before = Date.now();
  assert.deepEqual(await answer(bash('ls -l', s.cwd), s.home), ALLOW);
  const recs = evidenceLines(s);
  assert.equal(recs.length, 1);
  const r = recs[0];
  assert.equal(r.tool_name, 'Bash');
  assert.equal(r.agent_environment, 'claude-code');
  assert.equal(r.verdict, 'allow');
  assert.equal(r.rule, autoAllow.EVIDENCE_RULE);
  assert.match(r.payload_preview, / -l$/);
  assert.match(r.reason, /^auto-allowed: /);
  assert.ok(r.reason.includes(s.cwd), 'the project folder is named');
  assert.ok(Date.parse(r.timestamp) >= before - 1000);
  assert.equal(require('../lib/evidence').verifyEvidenceLedger(path.join(s.home, '.zn', 'evidence.jsonl')).valid, true);
});

test('evidence: a refused or asked call writes no record from auto-allow', async (t) => {
  const s = setup(t, ON);
  for (const command of ['ls | sh', 'cat .env', 'rm -rf x']) assert.equal(await answer(bash(command, s.cwd), s.home), null, command);
  assert.equal(await answer(permission('Read', { file_path: path.join(s.cwd, 'x') }, s.cwd), s.home), null);
  assert.deepEqual(evidenceLines(s), []);
  const off = setup(t);
  assert.equal(await answer(bash('ls', off.cwd), off.home), null);
  assert.deepEqual(evidenceLines(off), []);
});

test('evidence: a second allowed call is chained to the first record', async (t) => {
  const s = setup(t, ON);
  await answer(bash('pwd', s.cwd), s.home);
  await answer(bash('ls', s.cwd), s.home);
  const recs = evidenceLines(s);
  assert.equal(recs.length, 2);
  assert.equal(recs[1].prev_hash, recs[0].record_hash);
});

test('evidence: a secret in the command, and file contents, never reach the record', (t) => {
  const s = setup(t, ON);
  fs.writeFileSync(path.join(s.cwd, 'notes.txt'), 'file-body-marker-12345\n');
  const fake = 'sk-' + '0'.repeat(40);
  const ev = { tool: 'bash', toolName: 'Bash', cwd: s.cwd, input: { command: '/bin/echo ' + fake } };
  assert.equal(autoAllow.recordAllowed(ev, 'claude-code', s.home), true);
  assert.equal(autoAllow.recordAllowed({ tool: 'bash', toolName: 'Bash', cwd: s.cwd, input: { command: '/bin/cat ' + path.join(s.cwd, 'notes.txt') } }, 'claude-code', s.home), true);
  const text = fs.readFileSync(path.join(s.home, '.zn', 'evidence.jsonl'), 'utf8');
  assert.ok(!text.includes(fake), 'the key is not in the log');
  assert.ok(!text.includes('file-body-marker'), 'no file content');
  assert.equal(evidenceLines(s).length, 2);
  const long = { tool: 'bash', toolName: 'Bash', cwd: s.cwd, input: { command: '/bin/echo ' + 'a'.repeat(500) } };
  autoAllow.recordAllowed(long, 'claude-code', s.home);
  assert.ok(evidenceLines(s)[2].payload_preview.length <= 120);
});

test('evidence: a log that cannot be written means the call is not allowed (Claude Code asks)', async (t) => {
  const s = setup(t, ON);
  fs.mkdirSync(path.join(s.home, '.zn', 'evidence.jsonl'));
  assert.equal(await answer(bash('ls', s.cwd), s.home), null);
  assert.equal(counted(s.counter), 0, 'a call that was not allowed is not counted');
  const ev = { tool: 'bash', toolName: 'Bash', cwd: s.cwd, input: { command: '/bin/ls' } };
  assert.equal(autoAllow.recordAllowed(ev, 'claude-code', s.home), false);
});

test('evidence: a log file that is not writable means ask, and the real ~/.zn is untouched', async (t) => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return t.skip('root can write to a read-only file');
  const s = setup(t, ON);
  const real = path.join(os.homedir(), '.zn');
  const snapshot = () => (fs.existsSync(real) ? fs.readdirSync(real).sort().map((f) => f + ':' + fs.statSync(path.join(real, f)).mtimeMs).join('|') : 'absent');
  const before = snapshot();
  const log = path.join(s.home, '.zn', 'evidence.jsonl');
  fs.writeFileSync(log, '');
  fs.chmodSync(log, 0o444);
  t.after(() => { try { fs.chmodSync(log, 0o644); } catch (_) { /* gone */ } });
  assert.equal(await answer(bash('ls', s.cwd), s.home), null);
  assert.equal(counted(s.counter), 0);
  assert.equal(snapshot(), before, 'the real ~/.zn did not change');
  // Once the log can be written again the same call is allowed and recorded.
  fs.chmodSync(log, 0o644);
  assert.deepEqual(await answer(bash('ls', s.cwd), s.home), ALLOW);
  assert.equal(evidenceLines(s).length, 1);
});
