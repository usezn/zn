'use strict';
// ZN_LOCAL_ONLY=1 stops stats sharing and zn team calls: no request is made (HTTP layer stubbed, fictitious HOME).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');

const home = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'zn-local-only-all-'));
process.env.ZN_HOME = home;
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.ZN_LOCAL_ONLY = '1';
delete process.env.ZN_STATS;
const stats = require('../lib/stats');
const cli = require('../lib/stats-cli');
const { createApi } = require('../lib/team/api');

const realRequest = https.request;
let httpsCalls = 0;
https.request = () => { httpsCalls++; throw new Error('a request was made under ZN_LOCAL_ONLY'); };
test.after(() => { https.request = realRequest; fs.rmSync(home, { recursive: true, force: true }); });

test('stats with sharing on sends nothing and says so', async () => {
  const day = stats.today(new Date(Date.now() - 86400000));
  fs.writeFileSync(stats.statsFile(), JSON.stringify({
    version: 1, events: {},
    days: { [day]: { 'hook:claude-code': { checked: 5, blocked: 1, detections: { AWS_KEY: 1 } } } },
  }));
  fs.writeFileSync(path.join(path.dirname(stats.statsFile()), 'config.json'),
    JSON.stringify({ stats: { share: true, install_id: 'test-id', sent_until: '2000-01-01' } }));
  let out = '';
  const code = await cli.run([], (s) => { out += s; }, { confirm: async () => false });
  assert.equal(code, 0);
  assert.match(out, /ZN_LOCAL_ONLY is set, so nothing was sent/);
  assert.equal(httpsCalls, 0);
});

test('team API calls make no request under ZN_LOCAL_ONLY', async () => {
  let fetches = 0;
  const api = createApi({ base: 'https://api.example.test', token: 'zni_x', fetchImpl: async () => { fetches++; return new Response('{}'); } });
  await assert.rejects(() => api.ingest({ events: [] }), (e) => e.code === 'ZN_LOCAL_ONLY');
  await assert.rejects(() => api.getPolicy(), (e) => e.code === 'ZN_LOCAL_ONLY');
  assert.equal(fetches, 0);
});

test('zn team sync refuses with a message and a non-zero exit', async () => {
  const clientModule = require('../lib/vault/client');
  clientModule.createClient = () => { throw new Error('the vault must not be contacted'); };
  const { runTeamCommand } = require('../lib/team/cli');
  let err = '';
  const w = process.stderr.write;
  process.stderr.write = (s) => { err += s; return true; };
  let code;
  try { code = await runTeamCommand(['team', 'sync']); } finally { process.stderr.write = w; }
  assert.equal(code, 1);
  assert.match(err, /ZN_LOCAL_ONLY is set/);
  assert.equal(httpsCalls, 0);
});

test('connect and disconnect make no request under ZN_LOCAL_ONLY', async () => {
  const { connect, disconnect } = require('../lib/connect-cli');
  let reqs = 0;
  const io = (o) => ({ out: (s) => { o.out += s; }, err: (s) => { o.err += s; }, https: { request: () => { reqs++; throw new Error('request'); } },
    openBrowser: () => { reqs++; return true; }, tty: { requireHuman() {}, confirm: async () => { reqs++; return true; } } });
  let o = { out: '', err: '' };
  assert.equal(await connect([], io(o)), 1);
  assert.match(o.err, /ZN_LOCAL_ONLY is set/);
  o = { out: '', err: '' };
  assert.equal(await disconnect([], io(o)), 1);
  assert.match(o.err, /--no-revoke/);
  o = { out: '', err: '' };
  assert.equal(await disconnect(['--revoke'], io(o)), 1);
  assert.equal(reqs, 0);
  assert.equal(httpsCalls, 0);
});
