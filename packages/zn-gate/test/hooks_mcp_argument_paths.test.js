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

test('MCP arguments naming the zn state folder, credentials or devices are refused', async (t) => {
  const dir = tempDir(t, 'zn-mcppath-');
  const home = os.homedir();
  const denied = [
    { path: '~/.zn/vault.json' },
    { file: path.join(home, '.zn', 'audit.log') },
    { filename: '~/.ssh/id_rsa' },
    { target: path.join(home, '.aws', 'credentials') },
    { source: 'file://' + path.join(home, '.ssh', 'id_ed25519') },
    { items: [{ note: 'x', where: '~/.ssh/id_rsa' }] },
    { path: '\\\\.\\PhysicalDrive0' },
    { path: '\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\x' },
    { path: '\\\\?\\C:\\Users\\example\\.ssh\\id_rsa' },
  ];
  for (const a of denied) assert.equal((await verdict(dir, a)).v, 'deny', JSON.stringify(a));
});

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
  assert.match((await verdict(dir, { path: '\\\\.\\PhysicalDrive0' })).out, /device path/);
  assert.match((await verdict(dir, { path: '~/.zn/vault.json' })).out, /zn/);
});
