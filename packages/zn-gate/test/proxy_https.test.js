'use strict';
// HTTPS_PROXY / NO_PROXY for the outbound HTTPS calls. A fake CONNECT proxy on 127.0.0.1 records what it is asked;
// it never opens a connection onward, so nothing leaves this machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const https = require('https');
const { EventEmitter } = require('events');

const home = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'zn-proxy-'));
process.env.ZN_HOME = home;
process.env.HOME = home;
process.env.USERPROFILE = home;
for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'ZN_LOCAL_ONLY', 'ZN_CLOUD', 'ZN_API_KEY', 'NODE_USE_ENV_PROXY', 'NODE_TLS_REJECT_UNAUTHORIZED']) delete process.env[k];

const proxyLib = require('../lib/proxy');
const client = require('../lib/client');
const stats = require('../lib/stats');
const share = require('../lib/stats-share');
const connectCli = require('../lib/connect-cli');
const registry = require('../lib/package-registry');
const scanPackage = require('../lib/scan-package');
const teamApi = require('../lib/team/api');

const KEY = 'zn_test_key_0123456789abcdef';
const realRequest = https.request;

let server;
let heads = [];
let sockets = [];
let mode = 'refuse'; // refuse: 502 to every CONNECT; accept: 200, then record what the client sends
let afterTunnel = [];

test.before(async () => {
  server = net.createServer((sock) => {
    sockets.push(sock);
    let buf = '';
    let tunnelled = false;
    sock.on('error', () => {});
    sock.on('data', (d) => {
      if (tunnelled) { afterTunnel.push(d); return; }
      buf += d.toString('latin1');
      if (buf.indexOf('\r\n\r\n') < 0) return;
      heads.push(buf);
      if (mode === 'accept') { tunnelled = true; sock.write('HTTP/1.1 200 Connection established\r\n\r\n'); } else { sock.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
});
test.after(() => {
  https.request = realRequest;
  for (const s of sockets) s.destroy();
  server.close();
  fs.rmSync(home, { recursive: true, force: true });
});
test.beforeEach(() => {
  heads = []; sockets = []; afterTunnel = []; mode = 'refuse';
  https.request = realRequest;
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'ZN_LOCAL_ONLY', 'ZN_CLOUD', 'ZN_API_KEY']) delete process.env[k];
});

const proxyUrl = () => 'http://127.0.0.1:' + server.address().port;
const targets = () => heads.map((h) => h.split('\r\n')[0]);

// ---- the rules (same as Python's urllib) ----

test('no proxy variable: a direct call; HTTP_PROXY is not used for https', () => {
  assert.equal(proxyLib.proxyFor('https://api.usezn.com/x', {}), null);
  assert.equal(proxyLib.proxyFor('https://api.usezn.com/x', { HTTP_PROXY: 'http://p.example.com:3128' }), null);
  assert.equal(proxyLib.agentFor('https://api.usezn.com/x', {}), undefined);
});

test('https_proxy wins over HTTPS_PROXY; a bare host:port is read as http', () => {
  const u = proxyLib.proxyFor('https://api.usezn.com/x', { https_proxy: 'http://low.example.com:1', HTTPS_PROXY: 'http://up.example.com:2' });
  assert.equal(u.hostname, 'low.example.com');
  assert.equal(proxyLib.proxyFor('https://api.usezn.com/x', { HTTPS_PROXY: '192.0.2.10:3128' }).port, '3128');
});

test('NO_PROXY: host, subdomain, leading dot, wildcard, port; not a mere suffix of another name', () => {
  const env = (np) => ({ HTTPS_PROXY: 'http://p.example.com:3128', NO_PROXY: np });
  const via = (url, np) => proxyLib.proxyFor(url, env(np)) !== null;
  assert.equal(via('https://api.usezn.com/', 'api.usezn.com'), false);
  assert.equal(via('https://api.usezn.com/', 'usezn.com'), false);
  assert.equal(via('https://api.usezn.com/', '.usezn.com'), false);
  assert.equal(via('https://api.usezn.com/', 'other.example.com, usezn.com'), false);
  assert.equal(via('https://api.usezn.com/', '*'), false);
  assert.equal(via('https://api.usezn.com/', 'notusezn.com'), true);
  assert.equal(via('https://api.usezn.com/', 'example.com'), true);
  assert.equal(via('https://api.usezn.com:8443/', 'api.usezn.com:8443'), false);
  assert.equal(via('https://api.usezn.com/', 'api.usezn.com:8443'), true);
  assert.equal(proxyLib.proxyFor('https://api.usezn.com/', { HTTPS_PROXY: 'http://p.example.com:3128', no_proxy: 'usezn.com', NO_PROXY: 'other.com' }), null);
});

test('an unusable proxy URL is a plain error that never shows the credentials', () => {
  for (const bad of ['http://', 'socks5://p.example.com:1080', 'ftp://p.example.com', 'http://user:secretpw@']) {
    assert.throws(() => proxyLib.proxyFor('https://api.usezn.com/', { HTTPS_PROXY: bad }), (e) => /proxy setting \(HTTPS_PROXY\)/.test(e.message) && !/secretpw/.test(e.message), bad);
  }
});

// ---- each command goes through the proxy ----

async function cloudCall() {
  process.env.ZN_CLOUD = '1';
  process.env.ZN_API_KEY = KEY;
  return client.analyze('hello there', { apiKey: KEY, timeoutMs: 3000 });
}

test('the cloud check goes through the proxy (CONNECT api.usezn.com:443) and falls back to local rules', async () => {
  process.env.HTTPS_PROXY = proxyUrl();
  const r = await cloudCall();
  assert.deepEqual(targets(), ['CONNECT api.usezn.com:443 HTTP/1.1']);
  assert.equal(r.fallback, true);
  assert.match(String(r.cloud_error), /proxy refused the tunnel \(HTTP 502\)/);
  assert.ok(!heads[0].includes(KEY) && !/authorization/i.test(heads[0]), 'the key does not go to the proxy');
});

test('stats share goes through the proxy', async () => {
  process.env.HTTPS_PROXY = proxyUrl();
  const day = stats.today(new Date(Date.now() - 86400000));
  fs.writeFileSync(stats.statsFile(), JSON.stringify({ version: 1, events: {}, days: { [day]: { 'hook:claude-code': { checked: 3, blocked: 1, detections: { AWS_KEY: 1 } } } } }));
  fs.writeFileSync(path.join(path.dirname(stats.statsFile()), 'config.json'), JSON.stringify({ stats: { share: true, install_id: 'test-id', sent_until: stats.today(new Date(Date.now() - 3 * 86400000)) } }));
  const r = await share.sendPending({ now: new Date() });
  assert.equal(r.sent, 0);
  assert.ok(r.failed >= 1);
  assert.deepEqual([...new Set(targets())], ['CONNECT api.usezn.com:443 HTTP/1.1']);
});

test('connect (key check) goes through the proxy', async () => {
  process.env.HTTPS_PROXY = proxyUrl();
  const r = await connectCli.verifyKey(https, KEY);
  assert.equal(r.state, 'failed');
  assert.deepEqual(targets(), ['CONNECT api.usezn.com:443 HTTP/1.1']);
});

test('zn team goes through the proxy', async () => {
  process.env.HTTPS_PROXY = proxyUrl();
  const api = teamApi.createApi({ base: 'https://usezn.com', timeoutMs: 3000 });
  const r = await api.preview('zn_join_example');
  assert.equal(r.ok, false);
  assert.deepEqual(targets(), ['CONNECT usezn.com:443 HTTP/1.1']);
});

test('the package registry lookup and scan --package go through the proxy', async () => {
  process.env.HTTPS_PROXY = proxyUrl();
  await assert.rejects(registry.httpsFetch('https://registry.npmjs.org/left-pad', { timeoutMs: 3000 }), /proxy refused/);
  await assert.rejects(scanPackage.fetchPackageForScan('left-pad'), (e) => /could not reach the registry/.test(e.message));
  const seen = [...new Set(targets())];
  assert.deepEqual(seen, ['CONNECT registry.npmjs.org:443 HTTP/1.1']);
  assert.ok(targets().length >= 2);
});

test('proxy credentials are sent only when the proxy URL has them', async () => {
  process.env.HTTPS_PROXY = proxyUrl();
  await assert.rejects(registry.httpsFetch('https://registry.npmjs.org/left-pad', { timeoutMs: 3000 }));
  assert.ok(!/proxy-authorization/i.test(heads[0]));
  heads = [];
  process.env.HTTPS_PROXY = 'http://alice:s3cret@127.0.0.1:' + server.address().port;
  await assert.rejects(registry.httpsFetch('https://registry.npmjs.org/left-pad', { timeoutMs: 3000 }));
  assert.match(heads[0], new RegExp('Proxy-Authorization: Basic ' + Buffer.from('alice:s3cret').toString('base64').replace(/[+/=]/g, '\\$&')));
});

test('after a 200 the tunnel carries TLS addressed to the real host, not the request itself', async () => {
  mode = 'accept';
  process.env.HTTPS_PROXY = proxyUrl();
  await assert.rejects(registry.httpsFetch('https://registry.npmjs.org/left-pad', { timeoutMs: 800 }));
  const bytes = Buffer.concat(afterTunnel);
  assert.equal(bytes[0], 0x16, 'a TLS handshake starts the tunnel');
  assert.ok(bytes.includes(Buffer.from('registry.npmjs.org')), 'the server name is in the handshake');
  assert.ok(!bytes.includes(Buffer.from('GET /')), 'no plain request goes through');
});

// ---- NO_PROXY, ZN_LOCAL_ONLY, invalid proxy ----

function captureRequests() {
  const seen = [];
  https.request = (opts, cb) => {
    seen.push(opts);
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = () => { setImmediate(() => req.emit('error', new Error('stub: no network'))); };
    return req;
  };
  return seen;
}

test('NO_PROXY: a listed host is called directly, an unlisted one through the proxy', async () => {
  process.env.HTTPS_PROXY = proxyUrl();
  const seen = captureRequests();
  process.env.NO_PROXY = 'usezn.com';
  await connectCli.verifyKey(https, KEY);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].agent, undefined);
  process.env.NO_PROXY = 'example.org';
  await connectCli.verifyKey(https, KEY);
  assert.equal(seen.length, 2);
  assert.ok(seen[1].agent instanceof proxyLib.ConnectAgent);
  assert.deepEqual(heads, []);
});

test('ZN_LOCAL_ONLY: no call and no connection to the proxy', async () => {
  process.env.HTTPS_PROXY = proxyUrl();
  process.env.ZN_LOCAL_ONLY = '1';
  const seen = captureRequests();
  const r = await cloudCall();
  assert.notEqual(r.engine, 'cloud-v30');
  const api = teamApi.createApi({ base: 'https://usezn.com', timeoutMs: 3000 });
  assert.equal((await api.preview('zn_join_example')).ok, false);
  const day = stats.today(new Date(Date.now() - 86400000));
  fs.writeFileSync(stats.statsFile(), JSON.stringify({ version: 1, events: {}, days: { [day]: { 'hook:claude-code': { checked: 3, blocked: 1, detections: {} } } } }));
  fs.writeFileSync(path.join(path.dirname(stats.statsFile()), 'config.json'), JSON.stringify({ stats: { share: true, install_id: 'test-id', sent_until: stats.today(new Date(Date.now() - 3 * 86400000)) } }));
  assert.equal((await share.sendPending({ now: new Date() })).skipped, 'local-only');
  assert.equal(seen.length, 0);
  assert.equal(heads.length, 0);
  assert.equal(sockets.length, 0, 'the proxy was not even connected to');
});

test('an invalid proxy URL gives a plain error and nothing is sent directly', async () => {
  const seen = captureRequests();
  process.env.HTTPS_PROXY = 'socks5://127.0.0.1:1';
  const r = await cloudCall();
  assert.equal(r.fallback, true);
  assert.match(String(r.cloud_error), /proxy setting \(HTTPS_PROXY\) must be an http:\/\/ URL/);
  await assert.rejects(scanPackage.fetchPackageForScan('left-pad'), (e) => /could not reach the registry/.test(e.message));
  assert.equal(seen.length, 0);
  assert.equal(sockets.length, 0);
});
