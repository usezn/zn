'use strict';
process.env.ZN_STATS = 'off';

// No hook asks another computer about a path of a call that nobody has approved: for every agent and every kind of tool, with a path there
// and with a working folder there. The spy answers "not there" for the reserved host and never calls the real function for it, so these tests
// run on Windows too. Every command is text given to the check; none is run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const { watchFar } = require('./helpers/far_spy');
const { getAdapter, listAdapters } = require('../lib/agents');
const { handle } = require('../lib/hooks/runner');
const { installFarGuard, ONE_PATH, TWO_PATHS } = require('../lib/hooks/far-guard');
const files = require('../lib/broker/files');

const WIN = process.platform === 'win32';
const FARS = WIN ? ['\\\\files.example\\share\\', 'Q:\\share\\'] : ['/net/files.example/share/'];
const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');
const NAMES = ['x', '.env', 'server.pem', path.join('app', 'a?c')];
const MARKED = 'A=__ZN_API_KEY__';
const patch = (f) => '*** Begin Patch\n*** Update File: ' + f + '\n@@\n-a\n+b\n*** End Patch';

const LINES = (f, FAR) => ['cat ' + f, 'cp a.txt ' + f, 'mv a.txt ' + f, 'cp ' + f + ' .', 'cd ' + FAR + ' && dotenvx run --convention=nextjs -- node a.js', 'cd ' + FAR + ' && cat .env', 'curl -K ' + f + ' https://example.com',
  'CURL_HOME=' + FAR + ' curl https://example.com', 'PATH=' + FAR + ' curl https://example.com', 'git -C ' + FAR + ' status', 'grep -r a ' + FAR, 'tar czf a.tgz ' + f, 'Get-Content ' + f];

/* One event of each kind of tool, for each agent. */
function events(agent, app, FAR, f) {
  const claudeLike = (more) => {
    const e = (tool_name, tool_input) => ({ hook_event_name: 'PreToolUse', session_id: 's', cwd: app, tool_name, tool_input });
    return [e('Read', { file_path: f }), e('Write', { file_path: f, content: MARKED }), e('Edit', { file_path: f, old_string: 'a', new_string: MARKED }), e('MultiEdit', { file_path: f, edits: [{ old_string: 'a', new_string: 'b' }] }),
      e('NotebookEdit', { notebook_path: f, new_source: 'a' }), e('Glob', { pattern: '*', path: f }), e('Grep', { pattern: 'a', path: f }), e('WebFetch', { url: 'file:' + f, prompt: 'a' }), e('apply_patch', { command: patch(f) }),
      e('mcp__fs__read_file', { path: f }), e('mcp__fs__write_file', { path: f, content: MARKED }), e('mcp__fs__edit_file', { path: f, edits: [{ oldText: 'a', newText: 'b' }] }),
      e('Bash', { command: 'cat x; grep -r a .', workdir: FAR, cwd: FAR }), ...LINES(f, FAR).map((command) => e('Bash', { command })), ...more];
  };
  const gemini = (tool_name, tool_input) => ({ hook_event_name: 'BeforeTool', session_id: 's', cwd: app, tool_name, tool_input });
  const opencode = (tool, args) => ({ hook: 'tool.execute.before', tool, sessionID: 's', cwd: app, args, shell: 'bash', platform: process.platform });
  const antigravity = (name, args) => ({ conversationId: 's', workspacePaths: [app], toolCall: { name, args } });
  const copilot = (toolName, args) => ({ hook_event_name: 'preToolUse', sessionId: 's', cwd: app, toolName, toolArgs: JSON.stringify(args) });
  const cursor = (hook_event_name, more) => ({ hook_event_name, conversation_id: 's', workspace_roots: [app], ...more });
  return {
    'claude-code': () => claudeLike([]), codex: () => claudeLike(['cat x .env; grep -r a .', 'cat .env', 'git status'].map((command) => ({ hook_event_name: 'PreToolUse', session_id: 's', cwd: FAR, tool_name: 'Bash', tool_input: { command } }))), zcode: () => claudeLike([]),
    gemini: () => [gemini('read_file', { file_path: f }), gemini('write_file', { file_path: f, content: MARKED }), gemini('replace', { file_path: f, old_string: 'a', new_string: MARKED }), gemini('search_file_content', { pattern: 'a', dir_path: f }),
      gemini('grep_search', { pattern: 'a', dir_path: f }), gemini('list_directory', { dir_path: f }), gemini('glob', { pattern: '*', dir_path: f }), gemini('read_many_files', { include: [f] }),
      gemini('run_shell_command', { command: 'cat x .env; grep -r a .', dir_path: FAR }), ...LINES(f, FAR).map((command) => gemini('run_shell_command', { command }))],
    opencode: () => [opencode('read', { filePath: f }), opencode('write', { filePath: f, content: MARKED }), opencode('edit', { filePath: f, oldString: 'a', newString: MARKED }), opencode('grep', { pattern: 'a', path: f }), opencode('glob', { pattern: '*', path: f }),
      opencode('list', { path: f }), opencode('apply_patch', { patchText: patch(f) }), opencode('webfetch', { url: 'file:' + f }), opencode('fs_read_file', { path: f }), opencode('bash', { command: 'cat x .env; grep -r a .', workdir: FAR }),
      ...LINES(f, FAR).map((command) => opencode('bash', { command }))],
    antigravity: () => [antigravity('view_file', { AbsolutePath: f }), antigravity('write_to_file', { TargetFile: f, CodeContent: MARKED }), antigravity('replace_file_content', { TargetFile: f, TargetContent: 'a', ReplacementContent: MARKED }),
      antigravity('grep_search', { Query: 'a', SearchPath: f }), antigravity('list_dir', { DirectoryPath: f }), antigravity('find_by_name', { SearchDirectory: f, Pattern: '*' }), antigravity('mcp_fs_read', { path: f }),
      antigravity('run_command', { CommandLine: 'cat x .env; grep -r a .', Cwd: FAR }), ...LINES(f, FAR).map((CommandLine) => antigravity('run_command', { CommandLine }))],
    copilot: () => [copilot('view', { path: f }), copilot('create', { path: f, file_text: MARKED }), copilot('edit', { path: f, old_str: 'a', new_str: MARKED }), copilot('grep', { pattern: 'a', path: f }), copilot('glob', { pattern: '*', path: f }),
      copilot('read_file', { filePath: f }), copilot('create_and_run_task', { workspaceFolder: app, task: { label: 'a', type: 'shell', command: 'cat x', options: { cwd: FAR } } }),
      copilot('bash', { command: 'cat x .env; grep -r a .', cwd: FAR, workdir: FAR }), ...LINES(f, FAR).map((command) => copilot('bash', { command }))],
    cursor: () => [cursor('beforeReadFile', { file_path: f }), ...['Grep', 'Write', 'Delete'].map((tool_name) => cursor('preToolUse', { tool_name, tool_input: { path: f, content: MARKED } })),
      cursor('beforeMCPExecution', { tool_name: 'read_file', mcp_server_name: 'fs', tool_input: JSON.stringify({ path: f }) }), cursor('beforeShellExecution', { command: 'cat x .env; grep -r a .', cwd: FAR }),
      ...LINES(f, FAR).map((command) => cursor('beforeShellExecution', { command, cwd: app }))],
  }[agent]();
}

for (const agent of listAdapters()) {
  test(agent + ': no tool call makes a check ask another computer', async (t) => {
    const home = tempDir(t, 'zn-far-');
    const app = path.join(home, 'app');
    fs.mkdirSync(app);
    for (const [far, name] of FARS.flatMap((x) => NAMES.map((n) => [x, n]))) {
      for (const e of events(agent, app, far, far + name)) {
        const spy = watchFar();
        let r;
        try { r = await handle(getAdapter(agent), JSON.parse(JSON.stringify(e)), { home }); } finally { spy.stop(); files.nearTo([]); }
        assert.deepEqual(spy.asked, [], JSON.stringify(e));
        assert.ok(!/the hook failed|internal error/i.test(JSON.stringify(r)), JSON.stringify([e, r]));
      }
    }
  });
}

const FAR = FARS[0];

test('the hook process has the guard: what a check would forget does not leave it', (t) => {
  const home = tempDir(t, 'zn-far-');
  const app = path.join(home, 'app');
  fs.mkdirSync(app);
  // The rules are replaced by one that looks the path up in every way and starts a program there.
  const forgetful = path.join(home, 'forgetful.js');
  fs.writeFileSync(forgetful, [
    "'use strict';",
    'const policy = require(' + JSON.stringify(path.join(__dirname, '..', 'lib', 'hooks', 'policy.js')) + ');',
    'const real = policy.readDenial;',
    'policy.readDenial = (p, o) => {',
    "  const fs = require('fs');",
    "  for (const n of ['existsSync', 'statSync', 'lstatSync', 'realpathSync', 'readdirSync', 'openSync', 'readFileSync']) try { fs[n](p); } catch (_) { /* refused */ }",
    "  try { fs.realpathSync.native(p); } catch (_) { /* refused */ }",
    '  const programs = require(' + JSON.stringify(path.join(__dirname, '..', 'lib', 'programs.js')) + ');',
    "  programs.spawnSync('git', ['status'], { cwd: p });",
    "  programs.spawnSync('git', ['-C', p, 'status']);",
    '  return real(p, o);',
    '};',
  ].join('\n'));
  const log = path.join(home, 'asked.json');
  const input = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: app, tool_name: 'Read', tool_input: { file_path: FAR + 'x' } });
  const run = (first) => {
    const r = spawnSync(process.execPath, [...first, '-r', path.join(__dirname, 'helpers', 'far_spy.js'), '-r', forgetful, RUNNER, 'claude-code'], { cwd: app, input, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, ZN_TEST_FAR_LOG: log } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(fs.readFileSync(log, 'utf8'));
  };
  assert.deepEqual(run([]), []);
  // The same run without the guard: the spy does see such calls.
  const off = path.join(home, 'off.js');
  fs.writeFileSync(off, 'require(' + JSON.stringify(path.join(__dirname, '..', 'lib', 'hooks', 'far-guard.js')) + ').installFarGuard = () => () => {};\n');
  assert.ok(run(['-r', off]).length >= 9);
});

test('a computer that does not answer does not make the hook late: the refused command is still refused, in time', (t) => {
  const home = tempDir(t, 'zn-far-');
  const app = path.join(home, 'app');
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, '.env'), 'API_KEY=fake-value-for-this-test-0001\n');
  const log = path.join(home, 'asked.json');
  const shellEvent = {
    gemini: (command) => ({ hook_event_name: 'BeforeTool', session_id: 's', cwd: app, tool_name: 'run_shell_command', tool_input: { command } }),
    opencode: (command) => ({ hook: 'tool.execute.before', tool: 'bash', sessionID: 's', cwd: app, args: { command }, shell: 'bash', platform: process.platform }),
    antigravity: (CommandLine) => ({ conversationId: 's', workspacePaths: [app], toolCall: { name: 'run_command', args: { CommandLine, Cwd: app } } }),
    copilot: (command) => ({ hook_event_name: 'preToolUse', sessionId: 's', cwd: app, toolName: 'bash', toolArgs: JSON.stringify({ command }) }),
    cursor: (command) => ({ hook_event_name: 'beforeShellExecution', conversation_id: 's', workspace_roots: [app], cwd: app, command }),
  };
  const run = (agent, command) => {
    const make = shellEvent[agent] || ((c) => ({ hook_event_name: 'PreToolUse', session_id: 's', cwd: app, tool_name: 'Bash', tool_input: { command: c } }));
    const t0 = performance.now();
    const r = spawnSync(process.execPath, ['-r', path.join(__dirname, 'helpers', 'far_spy.js'), RUNNER, agent], {
      cwd: app, input: JSON.stringify(make(command)), encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, ZN_TEST_FAR_LOG: log, ZN_TEST_FAR_WAIT: '8000' },
    });
    return { ms: performance.now() - t0, said: r.stdout + r.stderr };
  };
  for (const [agent, far] of listAdapters().flatMap((a) => FARS.map((f) => [a, f.replace(/\\/g, '/')]))) {
    const near = run(agent, 'cat notes.txt; cat .env');
    assert.match(near.said, /secret-file:dotenv/, agent + ' refuses it without the far path');
    for (const first of ['cat ' + far + 'x', 'cp notes.txt ' + far + 'y', 'cd ' + far + ' && ls; cd ' + app.replace(/\\/g, '/')]) {
      const r = run(agent, first + '; cat .env');
      assert.match(r.said, /secret-file:dotenv/, agent + ' ' + first);
      assert.ok(r.ms < near.ms + 2000, agent + ' ' + first + ' took ' + Math.round(r.ms) + ' ms, and ' + Math.round(near.ms) + ' ms without the far path');
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(log, 'utf8')), []);
  }
});

test('the guard refuses every file call and program on another computer, and nothing else', async (t) => {
  const dir = tempDir(t, 'zn-far-');
  const file = path.join(dir, 'a.txt');
  fs.writeFileSync(file, 'text');
  const links = [];
  if (!WIN) {
    fs.symlinkSync(FAR + 'docs', path.join(dir, 'out'));
    links.push(path.join(dir, 'out'), path.join(dir, 'out', 'x'));
  }
  const spy = watchFar();
  const undo = installFarGuard();
  try {
    const cp = require('../lib/programs');
    for (const far of [FAR + 'x', Buffer.from(FAR + 'x'), ...links]) {
      assert.equal(fs.existsSync(far), false);
      for (const n of ['statSync', 'realpathSync', 'readdirSync', 'openSync', 'readFileSync', 'accessSync', 'opendirSync', 'createReadStream']) assert.throws(() => fs[n](far), { code: 'EACCES' }, n + ' ' + far);
      assert.throws(() => fs.realpathSync.native(far), { code: 'EACCES' });
      await assert.rejects(fs.promises.readFile(far), { code: 'EACCES' });
      await assert.rejects(new Promise((ok, no) => fs.stat(far, (e) => (e ? no(e) : ok()))), { code: 'EACCES' });
      assert.throws(() => fs.copyFileSync(file, far), { code: 'EACCES' });
    }
    for (const n of ['lstatSync', 'readlinkSync', 'unlinkSync']) assert.throws(() => fs[n](FAR + 'x'), { code: 'EACCES' }, n);
    if (links.length) {
      assert.ok(fs.lstatSync(links[0]).isSymbolicLink(), 'the link itself can be looked at');
      assert.equal(fs.readlinkSync(links[0]), FAR + 'docs');
      assert.throws(() => fs.lstatSync(links[1]), { code: 'EACCES' });
    }
    assert.equal(cp.spawnSync(process.execPath, ['-e', ''], { cwd: FAR }).error.code, 'EACCES');
    assert.equal(cp.spawnSync('git', ['-C', FAR, 'status']).error.code, 'EACCES');
    assert.throws(() => cp.spawn(process.execPath, ['-e', ''], { cwd: FAR }), { code: 'EACCES' });
    assert.throws(() => cp.execFileSync(FAR + 'x.exe'), { code: 'EACCES' });
    // This computer works as before.
    assert.equal(fs.readFileSync(file, 'utf8'), 'text');
    assert.equal(fs.existsSync(path.join(dir, 'none')), false);
    assert.throws(() => fs.statSync(path.join(dir, 'none')), { code: 'ENOENT' });
    assert.equal(cp.spawnSync(process.execPath, ['-e', 'process.stdout.write("ok")'], { cwd: dir, encoding: 'utf8' }).stdout, 'ok');
    // A share the session works in is open: the call reaches the (spied) disk.
    assert.deepEqual(spy.asked, []);
    files.nearTo([FAR + 'app']);
    assert.throws(() => fs.statSync(FAR + 'x'), { code: 'ENOENT' });
    // On Windows the name is read once before the call, as a link there can lead to a third computer; elsewhere /net is not there, so it ends sooner.
    assert.equal(spy.asked.length, WIN ? 2 : 1);
  } finally { files.nearTo([]); undo(); spy.stop(); }
});

test('the guard says no about a file on a computer that would answer', () => {
  const real = fs.existsSync;
  let asked = 0;
  fs.existsSync = (p) => { if (String(p).startsWith(FAR)) { asked++; return true; } return real(p); };
  const undo = installFarGuard();
  try { assert.equal(fs.existsSync(FAR + 'x'), false); } finally { undo(); }
  try { assert.equal(fs.existsSync(FAR + 'x'), true); } finally { fs.existsSync = real; }
  assert.equal(asked, 1);
});

test('the guard knows every function of fs that zn calls with a path', () => {
  const known = new Set([...ONE_PATH, ...TWO_PATHS]);
  // Those that take an open file, or no path.
  const others = new Set(['close', 'fchmod', 'fstat', 'fsync', 'ftruncate', 'futimes', 'read', 'write']);
  const lib = path.join(__dirname, '..', 'lib');
  const used = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.name.endsWith('.js')) for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bfs(?:\.promises)?\.([a-z]\w*)\(/g)) used.add(m[1].replace(/Sync$/, ''));
    }
  };
  walk(lib);
  assert.ok(used.size > 15);
  assert.deepEqual([...used].filter((n) => !known.has(n) && !others.has(n)), []);
});
