'use strict';
// A generic MCP tool call that names a protected path in its arguments is refused: the zn state folder, credential files, private
// key files and Windows device paths. Free text that only mentions a path, and ordinary project files, pass. Placeholder paths only.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const runner = require('../lib/hooks/runner');
const claude = require('../lib/agents/claude-code');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');

async function verdict(dir, args, tool = 'mcp__files__read_file') {
  const raw = { session_id: 's', cwd: dir, permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: args, tool_use_id: 't' };
  const res = await runner.handle(claude, raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'closed' });
  const out = JSON.stringify(res.output || {}) + ' ' + JSON.stringify(res.decision || {});
  return { v: /"deny"|"block"|"permissionDecision":"deny"/.test(out) ? 'deny' : 'allow', out };
}

function asWindows(fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  return Promise.resolve().then(fn).finally(() => Object.defineProperty(process, 'platform', real));
}

test('MCP arguments naming the zn state folder or credentials are refused', async (t) => {
  const dir = tempDir(t, 'zn-mcppath-');
  const home = os.homedir();
  const denied = [
    { path: '~/.zn/vault.json' },
    { file: path.join(home, '.zn', 'audit.log') },
    { filename: '~/.ssh/id_rsa' },
    { target: path.join(home, '.aws', 'credentials') },
    { source: 'file://' + path.join(home, '.ssh', 'id_ed25519') },
    { items: [{ note: 'x', where: '~/.ssh/id_rsa' }] },
  ];
  for (const a of denied) assert.equal((await verdict(dir, a)).v, 'deny', JSON.stringify(a));
});

test('on Windows, MCP arguments naming a device path with no drive are refused', (t) => asWindows(async () => {
  const dir = tempDir(t, 'zn-mcppath-');
  for (const a of [{ path: '\\\\.\\PhysicalDrive0' }, { path: '\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\x' }]) {
    const r = await verdict(dir, a);
    assert.equal(r.v, 'deny', JSON.stringify(a));
    assert.match(r.out, /device or volume path/);
  }
}));

test('MCP arguments naming a private key file are refused, a certificate is not', async (t) => {
  const dir = tempDir(t, 'zn-mcppath-');
  fs.writeFileSync(path.join(dir, 'a.key'), '-----BEGIN ' + 'PRIVATE KEY-----\nZmFrZQ==\n-----END ' + 'PRIVATE KEY-----\n');
  fs.writeFileSync(path.join(dir, 'b.pem'), '-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n');
  assert.equal((await verdict(dir, { path: path.join(dir, 'a.key') })).v, 'deny');
  assert.equal((await verdict(dir, { path: path.join(dir, 'b.pem') })).v, 'allow');
});

test('MCP arguments with project files and free text are allowed', async (t) => {
  const dir = tempDir(t, 'zn-mcppath-');
  const allowed = [
    { path: path.join(dir, 'src', 'index.js') },
    { path: 'README.md' },
    { file: './notes/todo.txt', content: 'plain text' },
    { message: 'how do I read ~/.ssh/id_rsa safely? it is a path in a sentence' },
    { text: 'the vault lives in ~/.zn and credentials in ~/.aws/credentials, said the doc' },
    { path: 'C:\\Users\\example\\project\\a.txt' },
  ];
  for (const a of allowed) assert.equal((await verdict(dir, a)).v, 'allow', JSON.stringify(a));
});

test('the refusal tells the agent what to do', async (t) => {
  const dir = tempDir(t, 'zn-mcppath-');
  assert.match((await verdict(dir, { path: '~/.zn/vault.json' })).out, /zn/);
});

// The path check fails closed: when the scan cannot run to the end, the call is refused with a reason, never passed unchecked.
const Module = require('module');
const copilot = require('../lib/agents/copilot');
const messages = require('../lib/messages');

test('a path scan that cannot be loaded refuses the MCP call', async (t) => {
  const dir = tempDir(t, 'zn-mcppath-');
  const load = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (request === '../agents/copilot' && parent && /[\\/]hooks[\\/]runner\.js$/.test(parent.filename || '')) throw new Error('load failure');
    return load.call(this, request, parent, ...rest);
  };
  t.after(() => { Module._load = load; });
  const r = await verdict(dir, { query: 'list the open issues' });
  assert.equal(r.v, 'deny');
  assert.match(r.out, /could not check the file names/);
});

test('a path scan that throws refuses the MCP call', async (t) => {
  const dir = tempDir(t, 'zn-mcppath-');
  const pathsOf = copilot.pathsOf;
  copilot.pathsOf = (args, opts) => {
    if (opts && opts.loose) throw new Error('scan failure');
    return pathsOf(args, opts);
  };
  t.after(() => { copilot.pathsOf = pathsOf; });
  const r = await verdict(dir, { path: 'README.md' });
  assert.equal(r.v, 'deny');
  assert.match(r.out, /could not check the file names/);
});

test('MCP arguments past the scan limits are refused with the reason', async (t) => {
  const dir = tempDir(t, 'zn-mcppath-');
  let deep = { note: 'leaf' };
  for (let i = 0; i < 12; i++) deep = { child: deep };
  const tooDeep = await verdict(dir, deep);
  assert.equal(tooDeep.v, 'deny');
  assert.match(tooDeep.out, /nested deeper than/);

  const manyObjects = { items: Array.from({ length: 600 }, (_, i) => ({ title: 'row ' + i })) };
  const objects = await verdict(dir, manyObjects);
  assert.equal(objects.v, 'deny');
  assert.match(objects.out, /could not read every file name/);

  const manyValues = { values: Array.from({ length: messages.MCP_ARGS_MAX_VALUES + 1 }, (_, i) => 'v' + i) };
  const values = await verdict(dir, manyValues);
  assert.equal(values.v, 'deny');
  assert.match(values.out, /values, more than zn reads/);
});

test('ordinary MCP arguments of mixed types are allowed', async (t) => {
  const dir = tempDir(t, 'zn-mcppath-');
  const args = {
    query: 'select name from example_table limit 10',
    options: { limit: 10, dryRun: false, ratio: 0.5, missing: null, tags: ['alpha', 'beta', 3, true, null] },
    items: Array.from({ length: 50 }, (_, i) => ({ id: i, title: 'note ' + i, nested: { depth: { ok: [1, 2, { leaf: 'x' }] } } })),
    path: 'notes/today.md',
  };
  assert.equal((await verdict(dir, args)).v, 'allow');
});

test('a protected path after more objects than the scan reads is refused', async (t) => {
  const dir = tempDir(t, 'zn-mcppath-');
  const list = Array.from({ length: 600 }, (_, i) => ({ title: 'row ' + i }));
  list.push({ where: '~/.ssh/id_rsa' });
  assert.equal((await verdict(dir, { list })).v, 'deny');
});

test('spaces around a protected path under any key do not hide it', async (t) => {
  const dir = tempDir(t, 'zn-mcppath-');
  for (const a of [{ where: ' ~/.ssh/id_rsa' }, { where: '\t~/.zn/vault.json' }, { where: '~/.ssh/id_rsa ' }, { path: '  ~/.aws/credentials' }]) {
    assert.equal((await verdict(dir, a)).v, 'deny', JSON.stringify(a));
  }
});
