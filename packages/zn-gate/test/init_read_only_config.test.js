'use strict';
// `init --wrap-mcp` and `--revert` on a read-only (mode 0444) MCP config: refused with a message that names the file
// and says it is read-only, reported as a failure, and the file stays as it was (same bytes, same mode, no backup).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { configureEnvironments } = require('../lib/init');

const CFG = JSON.stringify({ mcpServers: { fetch: { command: 'uvx', args: ['mcp-server-fetch'] } } }, null, 2);
const skip = { skip: process.platform === 'win32' ? 'POSIX modes' : false };
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-init-ro-')));
const env = (p) => [{ name: 'T', id: 'claude-desktop', filePath: p, key: 'mcpServers' }];
const listing = (d) => fs.readdirSync(d).sort();

test('wrap refuses a read-only config and leaves it untouched', skip, () => {
  const d = tmp();
  try {
    const f = path.join(d, 'mcp.json');
    fs.writeFileSync(f, CFG);
    fs.chmodSync(f, 0o444);
    const r = configureEnvironments({ envList: env(f) });
    const a = r.actions[0];
    assert.equal(a.status, 'error');
    assert.equal(a.failed, true);
    assert.ok(a.error.includes(f + ' is read-only, so zn did not change anything'), a.error);
    assert.equal(fs.readFileSync(f, 'utf8'), CFG);
    assert.equal(fs.statSync(f).mode & 0o777, 0o444);
    assert.deepEqual(listing(d), ['mcp.json'], 'no backup');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('wrap --dry-run on a read-only config also says it would be refused', skip, () => {
  const d = tmp();
  try {
    const f = path.join(d, 'mcp.json');
    fs.writeFileSync(f, CFG);
    fs.chmodSync(f, 0o444);
    const a = configureEnvironments({ envList: env(f), dryRun: true }).actions[0];
    assert.equal(a.failed, true);
    assert.match(a.error, /is read-only/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('revert refuses a read-only config and leaves it untouched', skip, () => {
  const d = tmp();
  try {
    const f = path.join(d, 'mcp.json');
    const wrapped = '{"mcpServers":{"x":{"command":"npx","args":["-y","zn-gate","wrap","--","a"]}}}';
    fs.writeFileSync(f, wrapped);
    fs.writeFileSync(f + '.bak.1700000000000', CFG);
    fs.chmodSync(f, 0o444);
    const a = configureEnvironments({ envList: env(f), revert: true }).actions[0];
    assert.equal(a.status, 'skipped_unsafe');
    assert.equal(a.failed, true);
    assert.ok(a.error.includes(f + ' is read-only, so zn did not change anything'), a.error);
    assert.equal(fs.readFileSync(f, 'utf8'), wrapped);
    assert.equal(fs.statSync(f).mode & 0o777, 0o444);
    assert.deepEqual(listing(d), ['mcp.json', 'mcp.json.bak.1700000000000']);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
