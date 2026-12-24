'use strict';
process.env.ZN_STATS = 'off';

// OpenCode 2.x `execute` tool (runs code): zn checks its text with the rules for bash commands.
// The plugin's "runner" here is a script that answers with the real rules of the adapter.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { tempDir } = require('./helpers/tmp');
const opencode = require('../lib/agents/opencode');

const skip = { skip: process.platform === 'win32' && 'the fake runner is a POSIX script' };

async function loadPlugin(t) {
  const dir = tempDir(t, 'zn-oc2x-');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const runner = path.join(dir, 'runner.js');
  const lib = (p) => JSON.stringify(path.resolve(__dirname, p));
  fs.writeFileSync(runner, [
    "process.env.ZN_STATS = 'off'; process.env.HOME = " + JSON.stringify(home) + "; process.env.USERPROFILE = " + JSON.stringify(home) + ";",
    "const runner = require(" + lib('../lib/hooks/runner') + ");",
    "const { getAdapter } = require(" + lib('../lib/agents') + ");",
    "const { createFakeVault } = require(" + lib('./helpers/fake_vault') + ");",
    "const fakeEngine = require(" + lib('./helpers/fake_engine') + ");",
    "let s = ''; process.stdin.on('data', (c) => { s += c; });",
    "process.stdin.on('end', async () => {",
    "  const r = await runner.handle(getAdapter('opencode'), JSON.parse(s), { engine: fakeEngine, vault: createFakeVault(), failMode: 'closed', znRunPrefix: 'ZN_AGENT=x node run.js --' });",
    "  process.stdout.write(JSON.stringify(r.output));",
    "});",
  ].join('\n'));
  const file = path.join(dir, 'zn-gate.mjs');
  fs.writeFileSync(file, opencode.pluginSource({ scope: 'user', nodePath: process.execPath, runnerPath: runner }));
  return { dir, mod: await import(pathToFileURL(file).href) };
}

function fakeContext() {
  const hooks = {};
  const ctx = { location: { directory: process.cwd() }, tool: { hook: async (n, fn) => { hooks['tool.' + n] = fn; } }, session: { get: async () => ({ location: { directory: process.cwd() } }), hook: async (n, fn) => { hooks['session.' + n] = fn; } } };
  return { hooks, ctx };
}

// A command the rules for bash block (it is in the policy tests as blocked).
const BLOCKED = 'rm -rf ~/.cursor';

test('2.x execute: a command the bash rules block is blocked in an execute call too, from either argument name', skip, async (t) => {
  const p = await loadPlugin(t);
  const f = fakeContext();
  await p.mod.default.setup(f.ctx);
  const before = f.hooks['tool.execute.before'];
  await assert.rejects(before({ tool: 'shell', sessionID: 's', input: { command: BLOCKED } }), /protected|configuration/, 'blocked as shell');
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { command: BLOCKED } }), /protected|configuration/);
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { code: BLOCKED, language: 'bash' } }), /protected|configuration/);
  // An ordinary call goes through and is left as it was.
  const ok = { tool: 'execute', sessionID: 's', input: { code: 'console.log(1 + 1)', language: 'javascript' } };
  await before(ok);
  assert.deepEqual(ok.input, { code: 'console.log(1 + 1)', language: 'javascript' });
});

test('2.x execute: a call with no text to read is blocked', skip, async (t) => {
  const p = await loadPlugin(t);
  const f = fakeContext();
  await p.mod.default.setup(f.ctx);
  const before = f.hooks['tool.execute.before'];
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: {} }), /cannot read/);
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { code: 42 } }), /cannot read/);
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { code: '', command: '', language: 'bash' } }), /cannot read/);
});

test('2.x execute: every code argument is checked, not only the first one', skip, async (t) => {
  const p = await loadPlugin(t);
  const f = fakeContext();
  await p.mod.default.setup(f.ctx);
  const before = f.hooks['tool.execute.before'];
  const BLOCKS = /protected|configuration/;
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { command: 'ls', code: BLOCKED } }), BLOCKS);
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { code: 'console.log(1)', script: BLOCKED } }), BLOCKS);
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { code: 'console.log(1)', source: BLOCKED } }), BLOCKS);
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { command: BLOCKED, code: 'console.log(1)' } }), BLOCKS);
  // Two harmless texts go through, unchanged.
  const ok = { tool: 'execute', sessionID: 's', input: { command: 'ls', code: 'console.log(1)', language: 'bash', timeout: 30 } };
  await before(ok);
  assert.deepEqual(ok.input, { command: 'ls', code: 'console.log(1)', language: 'bash', timeout: 30 });
});

test('2.x execute: an argument zn does not know is blocked, whatever its text', skip, async (t) => {
  const p = await loadPlugin(t);
  const f = fakeContext();
  await p.mod.default.setup(f.ctx);
  const before = f.hooks['tool.execute.before'];
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { code: 'console.log(1)', program: 'ls' } }), /cannot read/);
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { code: 'console.log(1)', files: ['a.js'] } }), /cannot read/);
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { code: 'console.log(1)', options: { shell: 'bash' } } }), /cannot read/);
  await assert.rejects(before({ tool: 'execute', sessionID: 's', input: { code: 'console.log(1)', language: ['bash'] } }), /cannot read/);
  // Known settings, numbers, flags and empty values are not code.
  const ok = { tool: 'execute', sessionID: 's', input: { code: 'console.log(1)', language: 'javascript', description: 'print', workdir: '.', background: false, extra: '', note: null } };
  await before(ok);
});
