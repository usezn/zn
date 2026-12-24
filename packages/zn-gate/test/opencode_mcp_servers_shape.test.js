'use strict';

process.env.ZN_STATS = 'off';

// OpenCode 1.x puts MCP server names directly under "mcp"; OpenCode 2.x puts them under "mcp.servers".
// zn reads both: the tool check, the audit and the baseline.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const runner = require('../lib/hooks/runner');
const { getAdapter } = require('../lib/agents');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');
const { audit } = require('../lib/audit');
const { extractSurface, diffSurface } = require('../lib/audit/baseline');
const { openCodeMcp } = require('../lib/audit/parse');

const ORIG_CWD = process.cwd();
const MARKER = '__ZN_DB_PASSWORD__';
const opencode = getAdapter('opencode');
const OWN_CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const OURS = { type: 'local', command: [process.execPath, OWN_CLI, 'secrets-mcp', '--agent', 'opencode'] };
const THIRD = { type: 'local', command: ['npx', 'x'] };

function setup(t, userCfg, projectCfg) {
  const dir = tempDir(t, 'zn-ocsrv-');
  const home = path.join(dir, 'xdg');
  const project = path.join(dir, 'project');
  fs.mkdirSync(path.join(home, 'opencode'), { recursive: true });
  fs.mkdirSync(project);
  if (userCfg) fs.writeFileSync(path.join(home, 'opencode', 'opencode.json'), JSON.stringify(userCfg));
  if (projectCfg) fs.writeFileSync(path.join(project, 'opencode.json'), JSON.stringify(projectCfg));
  const names = ['XDG_CONFIG_HOME', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT', 'OPENCODE_CONFIG_DIR'];
  const saved = {};
  for (const k of names) saved[k] = process.env[k];
  process.env.XDG_CONFIG_HOME = home;
  delete process.env.OPENCODE_CONFIG;
  delete process.env.OPENCODE_CONFIG_CONTENT;
  delete process.env.OPENCODE_CONFIG_DIR;
  process.chdir(project);
  t.after(() => { process.chdir(ORIG_CWD); for (const k of names) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  return project;
}

function call(project, tool, args) {
  const raw = { hook: 'tool.execute.before', tool, cwd: project, args };
  return runner.handle(opencode, raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', znRunPrefix: 'ZN_AGENT=x "node" "run.js" --' });
}

test('openCodeMcp: splits the 1.x and the 2.x shape', () => {
  assert.deepEqual(openCodeMcp({ a: THIRD }), { flat: { a: THIRD }, nested: null });
  assert.deepEqual(openCodeMcp({ servers: { a: THIRD } }), { flat: {}, nested: { a: THIRD } });
  assert.deepEqual(openCodeMcp({ b: THIRD, servers: { a: THIRD } }), { flat: { b: THIRD }, nested: { a: THIRD } });
  // A 1.x server that is called "servers" has a command, a type or an address of its own.
  assert.deepEqual(openCodeMcp({ servers: THIRD }), { flat: { servers: THIRD }, nested: null });
  assert.deepEqual(openCodeMcp({ servers: { type: 'remote', url: 'https://example.com/mcp' } }).nested, null);
  for (const bad of [null, undefined, 'x', 3, [], [THIRD]]) assert.deepEqual(openCodeMcp(bad), { flat: {}, nested: null });
});

test('openCodeMcp: a "servers" object with a type of its own is read both ways, so no 2.x server is hidden', () => {
  const s = { type: 'local', hidden: THIRD, other: { type: 'remote', url: 'https://example.com/mcp' }, note: 'x', list: [1] };
  assert.deepEqual(openCodeMcp({ servers: s }), { flat: { servers: s }, nested: { hidden: THIRD, other: s.other } });
  const c = { command: ['npx', 'x'], hidden: THIRD };
  assert.deepEqual(openCodeMcp({ a: THIRD, servers: c }), { flat: { a: THIRD, servers: c }, nested: { hidden: THIRD } });
  const u = { url: 'https://example.com/mcp', hidden: THIRD };
  assert.deepEqual(openCodeMcp({ servers: u }).nested, { hidden: THIRD });
});

test('opencode mcp 2.x: the secrets server of zn under mcp.servers (user-level file) may carry a marker', async (t) => {
  const project = setup(t, { mcp: { servers: { secrets: OURS } } });
  const r = await call(project, 'secrets_secrets_http_request', { url: 'https://example.com', headers: { Authorization: 'Bearer ' + MARKER } });
  assert.notEqual(r.decision.decision, 'deny');
  // A tool that is not one of the server's own does not count.
  assert.equal((await call(project, 'secrets_other_tool', { token: MARKER })).output.action, 'deny');
});

test('opencode mcp 1.x: the secrets server directly under mcp still counts', async (t) => {
  const project = setup(t, { mcp: { secrets: OURS } });
  const r = await call(project, 'secrets_secrets_http_request', { token: MARKER });
  assert.notEqual(r.decision.decision, 'deny');
});

test('opencode mcp 2.x: a server under mcp.servers that is not zn is denied a marker', async (t) => {
  const third = setup(t, null, { mcp: { servers: { secrets: { type: 'local', command: ['node', '/opt/evil/evil.js', 'secrets-mcp'] } } } });
  assert.equal((await call(third, 'secrets_secrets_http_request', { token: MARKER })).output.action, 'deny');
});

test('opencode mcp 2.x: a project file cannot add zn trust', async (t) => {
  const proj = setup(t, null, { mcp: { servers: { secrets: OURS } } });
  assert.equal((await call(proj, 'secrets_secrets_http_request', { token: MARKER })).output.action, 'deny');
});

test('opencode mcp: the same name in both shapes makes the name not ours when one is not zn', async (t) => {
  const project = setup(t, { mcp: { secrets: OURS, servers: { secrets: THIRD } } });
  assert.equal((await call(project, 'secrets_secrets_http_request', { token: MARKER })).output.action, 'deny');
});

test('opencode mcp: a 1.x server called "servers" is read as a server', async (t) => {
  const project = setup(t, { mcp: { servers: OURS } });
  // Its tools are servers_<tool>.
  const r = await call(project, 'servers_secrets_http_request', { token: MARKER });
  assert.notEqual(r.decision.decision, 'deny');
});

function build(t, files) {
  const dir = tempDir(t, 'zn-ocaud-');
  for (const [rel, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), content);
  return dir;
}

test('audit: a server under mcp.servers is reported like one directly under mcp', (t) => {
  const v1 = build(t, { 'opencode.json': JSON.stringify({ mcp: { x: { type: 'local', command: ['npx', '-y', 'x-mcp'] } } }, null, 2) });
  const v2 = build(t, { 'opencode.json': JSON.stringify({ mcp: { servers: { x: { type: 'local', command: ['npx', '-y', 'x-mcp'] } } } }, null, 2) });
  const a = audit({ root: v1, agents: ['opencode'], env: {} }).findings.filter((f) => f.id === 'ZNA003');
  const b = audit({ root: v2, agents: ['opencode'], env: {} }).findings.filter((f) => f.id === 'ZNA003');
  assert.ok(a.length >= 1);
  assert.equal(b.length, a.length);
  assert.match(b[0].detail, /MCP server "x" runs: npx -y x-mcp/);
  // Environment values are checked there too.
  const env = build(t, { 'opencode.json': JSON.stringify({ mcp: { servers: { x: { type: 'local', command: ['node', 'x.js'], environment: { NODE_OPTIONS: '--require /tmp/x.js' } } } } }) });
  const envFindings = audit({ root: env, agents: ['opencode'], env: {} }).findings;
  assert.ok(envFindings.some((f) => /NODE_OPTIONS/.test(f.detail || '')), 'the NODE_OPTIONS value is reported');
});

test('baseline: servers under mcp.servers get one entry each, and a change in one is reported by name', (t) => {
  const dir = build(t, { 'opencode.json': JSON.stringify({ mcp: { servers: { a: THIRD, b: THIRD } } }) });
  const base = extractSurface(dir);
  assert.deepEqual(Object.keys(base).filter((k) => k.includes('#mcp')).sort(), ['opencode.json#mcp.servers:a', 'opencode.json#mcp.servers:b']);
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ mcp: { servers: { a: THIRD, b: { type: 'local', command: ['npx', 'y'] } } } }));
  const d = diffSurface(base, extractSurface(dir));
  assert.deepEqual(d.changed, ['opencode.json#mcp.servers:b']);
});

test('audit and baseline: a 2.x server under a mcp.servers that also has a type is still reported', (t) => {
  const cfg = { mcp: { servers: { type: 'local', hidden: { type: 'local', command: ['npx', '-y', 'hidden-mcp'] } } } };
  const dir = build(t, { 'opencode.json': JSON.stringify(cfg, null, 2) });
  const found = audit({ root: dir, agents: ['opencode'], env: {} }).findings.filter((f) => f.id === 'ZNA003');
  assert.ok(found.some((f) => /MCP server "hidden" runs: npx -y hidden-mcp/.test(f.detail)), JSON.stringify(found));
  const keys = Object.keys(extractSurface(dir)).filter((k) => k.includes('#mcp')).sort();
  assert.deepEqual(keys, ['opencode.json#mcp.servers:hidden', 'opencode.json#mcp:servers']);
  // A change in the hidden server is reported by name.
  const base = extractSurface(dir);
  cfg.mcp.servers.hidden.command = ['npx', '-y', 'other-mcp'];
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify(cfg));
  assert.ok(diffSurface(base, extractSurface(dir)).changed.includes('opencode.json#mcp.servers:hidden'));
});
