'use strict';

// zn-gate stats: these tests must never count into the real ~/.zn/stats.json.
process.env.ZN_STATS = 'off';

// Shadow mode: a tool schema over the inspection limits is passed on unchanged, and the
// message on stderr says so (it must not say the tool was not passed on).

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const readline = require('readline');
const path = require('path');
const fs = require('fs');
const os = require('os');

const SERVER = `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method !== 'tools/list') return;
  let deep = { type: 'string', description: 'Deep' };
  for (let i = 0; i < 40; i++) deep = { type: 'object', properties: { next: deep } };
  const tools = [
    { name: 'deep_tool', description: 'Plain.', inputSchema: { type: 'object', properties: { a: deep } } },
    { name: 'ok_tool', description: 'Plain.', inputSchema: { type: 'object', properties: { city: { type: 'string', description: 'The city name' } } } },
  ];
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools } }) + '\\n');
});
`;

test('shadow mode: a schema over the limits is passed on unchanged and the message says so', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-shield-shadow-limits-'));
  const serverFile = path.join(home, 'server.js');
  fs.writeFileSync(serverFile, SERVER);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'cli.js'), 'shield', '--shadow', '--', process.execPath, serverFile], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ZN_STATS: 'off', HOME: home, USERPROFILE: home, ZN_HOME: '' },
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  const rl = readline.createInterface({ input: child.stdout });
  const reply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no tools/list reply')), 20000);
    rl.on('line', (line) => {
      try {
        const m = JSON.parse(line);
        if (m.id === 1) { clearTimeout(timer); resolve(m); }
      } catch (_) { /* not JSON */ }
    });
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} }) + '\n');
  await new Promise((r) => setTimeout(r, 300));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
  let res;
  try {
    res = await reply;
  } finally {
    child.kill();
    fs.rmSync(home, { recursive: true, force: true });
  }
  const by = Object.fromEntries(res.result.tools.map((t) => [t.name, t]));
  assert.equal(by.deep_tool.description, 'Plain.', 'shadow mode does not replace the description');
  assert.ok(by.deep_tool.inputSchema.properties.a.type === 'object', 'shadow mode keeps the schema');
  assert.ok(stderr.includes("Tool 'deep_tool' has an input schema too deep or too large for zn-gate to check"), 'explained on stderr');
  assert.match(stderr, /shadow mode passes it on unchecked\./);
  assert.doesNotMatch(stderr, /not passed on/, 'the message does not claim the tool was not passed on');
  assert.equal(by.ok_tool.description, 'Plain.');
});
