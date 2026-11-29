'use strict';

// `shield --verbose` prints the documented lines (spawn, each inspected request, each redaction) on stderr only:
// stdout carries the MCP protocol and must hold nothing else. A --verbose after the `--` belongs to the wrapped
// server, not to the shield. Fake server, fake key, temporary home.
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cli = path.join(__dirname, '..', 'bin', 'cli.js');

const SERVER = `
  const rl = require('readline').createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const m = JSON.parse(line);
    if (m.method === 'tools/call') {
      const text = 'token ' + 'AKIA' + 'IOSFODNN7EXAMPLE';
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text }] } }) + '\\n');
    }
  });
`;

function run(t, shieldArgs, serverArgs = [], extraEnv = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-shield-verbose-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: '', ZN_LOCAL_ONLY: 'true' };
  delete env.ZN_VERBOSE;
  delete env.DEBUG;
  Object.assign(env, extraEnv);
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [cli, 'shield', ...shieldArgs, '--', process.execPath, '-e', SERVER, ...serverArgs], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (code) => resolve({ code, stdout, stderr }));
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'echo', arguments: { q: 'hello' } } }) + '\n');
    setTimeout(() => p.stdin.end(), 1500);
  });
}

test('shield --verbose prints the request and redaction lines on stderr', async (t) => {
  const r = await run(t, ['--verbose']);
  assert.match(r.stderr, /\[zn-shield\] Spawning wrapped MCP server/);
  assert.match(r.stderr, /\[zn-shield\] Intercepting request tools\/call \[7\]: tool=echo/);
  assert.match(r.stderr, /\[zn-shield\] Redacted \d+ secret\(s\) from output of tool 'echo'/);
});

test('shield --verbose keeps stdout to protocol messages only', async (t) => {
  const r = await run(t, ['--verbose']);
  const lines = r.stdout.split('\n').filter(Boolean);
  assert.ok(lines.length >= 1, 'the tool answer arrives');
  for (const l of lines) assert.doesNotThrow(() => JSON.parse(l), l);
  assert.doesNotMatch(r.stdout, /zn-shield|Spawning|Intercepting/);
});

test('shield without --verbose prints none of those lines', async (t) => {
  const r = await run(t, []);
  assert.doesNotMatch(r.stderr, /Spawning wrapped|Intercepting request|Redacted \d+ secret/);
});

test('ZN_VERBOSE=1 turns the same lines on for the shield', async (t) => {
  const r = await run(t, [], [], { ZN_VERBOSE: '1' });
  assert.match(r.stderr, /Spawning wrapped MCP server/);
});

test('a --verbose after the -- is an argument of the server, not of the shield', async (t) => {
  const r = await run(t, [], ['--verbose']);
  assert.doesNotMatch(r.stderr, /Spawning wrapped|Intercepting request/);
});
