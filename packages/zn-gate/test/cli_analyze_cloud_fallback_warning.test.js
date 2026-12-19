'use strict';
// When the cloud call fails, `zn-gate analyze` uses the local rules and must say so on stderr (stdout and exit code stay).
process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { execFile } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const KEY = 'zn_test_' + 'a1b2c3d4e5f6a7b8c9d0e1f2';
const TEXT = 'The quarterly report lists the shipping dates for each warehouse.';
const WARNING = '[zn-gate] Warning: the cloud check failed, so this verdict comes from the local rules only.';

function gate(status, reply) {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(reply)); });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: 'http://127.0.0.1:' + server.address().port + '/v30/analyze' })));
}

function runCli(url, extra) {
  const env = { ...process.env, ZN_STATS: 'off', ZN_CLOUD: '1', ZN_API_KEY: KEY, ZN_API_URL: url };
  delete env.ZN_LOCAL_ONLY; delete env.ZN_VERBOSE;
  return new Promise((resolve) => execFile(process.execPath, [CLI, 'analyze', ...(extra || []), '--', TEXT], { env, timeout: 30000 },
    (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
}

test('a failed cloud call prints one warning line on stderr, keeps exit 0 and the JSON on stdout', async (t) => {
  const g = await gate(500, { error: 'boom' });
  t.after(() => g.server.close());
  const r = await runCli(g.url);
  assert.equal(r.code, 0);
  assert.equal(r.stderr.split('\n').filter((l) => l.includes('Warning')).length, 1, r.stderr);
  assert.ok(r.stderr.includes(WARNING), r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.fallback, true);
  assert.equal(out.mode, 'oss-local');
});

test('a working cloud call prints no warning', async (t) => {
  const g = await gate(200, { verdict: 'allow', confidence: 0.01, rule: 'none', decided_by: 'ml' });
  t.after(() => g.server.close());
  const r = await runCli(g.url);
  assert.equal(r.code, 0);
  assert.equal(r.stderr.includes('Warning'), false, r.stderr);
  assert.equal(JSON.parse(r.stdout).mode, 'hybrid-cloud');
});
