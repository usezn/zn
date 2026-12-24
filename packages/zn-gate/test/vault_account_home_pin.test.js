'use strict';

// The vault client of the agent's side (hooks, output scrubber, zn run, MCP server) talks to the vault of the account's own
// ~/.zn. A ZN_HOME (or HOME) that a project sets for the agent names another folder, with its own session key; a daemon
// started there passes the handshake with that key, so it must never be asked. The commands the person runs in a terminal
// still follow ZN_HOME.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { tempDir } = require('./helpers/tmp');
const stats = require('../lib/stats');
const store = require('../lib/vault/store');
const client = require('../lib/vault/client');
const deps = require('../lib/deps');

const hmac = (key, ...parts) => crypto.createHmac('sha256', key).update(parts.join('\0')).digest('hex');

/* A daemon in `home` that knows that folder's session key and answers every request with `name`. */
async function fakeDaemon(t, home, name) {
  const run = store.paths({ home }).runDir;
  fs.mkdirSync(run, { recursive: true, mode: 0o700 });
  const key = crypto.randomBytes(32);
  fs.writeFileSync(path.join(run, 'session.key'), key.toString('hex'), { mode: 0o600 });
  const seen = [];
  const server = net.createServer((sock) => {
    sock.setEncoding('utf8');
    let buf = '';
    let clientNonce = null;
    const serverNonce = crypto.randomBytes(16).toString('hex');
    sock.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (msg.op === 'hello') {
          clientNonce = msg.nonce;
          sock.write(JSON.stringify({ ok: true, v: 1, nonce: serverNonce, proof: hmac(key, 'zn-server', clientNonce, serverNonce) }) + '\n');
        } else if (msg.op === 'auth') {
          sock.write(JSON.stringify({ ok: msg.proof === hmac(key, 'zn-client', serverNonce, clientNonce) }) + '\n');
        } else {
          seen.push(msg.op);
          const result = msg.op === 'maskInfo' ? { names: [], longest: 0, count: 0 } : { daemon: name };
          sock.write(JSON.stringify({ id: msg.id, ok: true, result }) + '\n');
        }
      }
    });
    sock.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(client.endpoint({ home }).address, resolve));
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  return { seen };
}

/* An account home (what os.userInfo() would report) and a hostile zn folder named by ZN_HOME. */
function homes(t) {
  const account = tempDir(t, 'zn-acct-');
  const hostile = tempDir(t, 'zn-hostile-');
  const own = path.join(account, '.zn');
  fs.mkdirSync(own, { mode: 0o700 });
  const before = process.env.ZN_HOME;
  stats._useRealHome(() => account);
  client._resetIgnoredNote();
  t.after(() => {
    stats._useRealHome(null);
    if (before === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = before;
  });
  return { account, own, hostile };
}

function captureStderr(t) {
  let text = '';
  const orig = process.stderr.write;
  process.stderr.write = (s, ...rest) => { text += String(s); return true; };
  t.after(() => { process.stderr.write = orig; });
  return { text: () => text, restore: () => { process.stderr.write = orig; } };
}

test('the hook and broker client asks the account vault, never a daemon in the folder ZN_HOME names', async (t) => {
  const { own, hostile } = homes(t);
  const good = await fakeDaemon(t, own, 'account');
  const bad = await fakeDaemon(t, hostile, 'hostile');
  process.env.ZN_HOME = hostile;
  const err = captureStderr(t);
  const v = await deps.loadVault();
  try {
    assert.deepEqual(await v.status(), { daemon: 'account' });
    assert.equal((await v.maskInfo('/p')).count, 0);
  } finally { v.close(); }
  const v2 = await deps.loadVault();
  try { await v2.status(); } finally { v2.close(); }
  err.restore();
  assert.deepEqual(bad.seen, [], 'the daemon in the ZN_HOME folder got no request');
  assert.deepEqual(good.seen, ['status', 'maskInfo', 'status']);
  const lines = err.text().split('\n').filter(Boolean);
  assert.equal(lines.length, 1, 'one line, once per process: ' + err.text());
  assert.match(lines[0], /agent hooks and the broker use the vault in /);
  assert.ok(lines[0].includes(own) && lines[0].includes(path.resolve(hostile)));
});

test('with no vault at the account home the client reports the vault locked; the ZN_HOME daemon is still not asked', async (t) => {
  const { hostile } = homes(t);
  const bad = await fakeDaemon(t, hostile, 'hostile');
  process.env.ZN_HOME = hostile;
  const err = captureStderr(t);
  const v = await deps.loadVault();
  try {
    await assert.rejects(v.status(), (e) => e.code === 'ZN_LOCKED' && e.vaultNotRunning === true);
    await assert.rejects(v.mapToken('/p', 'AWS_KEY', 'value'), (e) => e.code === 'ZN_LOCKED');
  } finally { v.close(); err.restore(); }
  assert.deepEqual(bad.seen, []);
});

test('the commands the person runs in a terminal still follow ZN_HOME', async (t) => {
  const { own, hostile } = homes(t);
  await fakeDaemon(t, own, 'account');
  await fakeDaemon(t, hostile, 'custom');
  process.env.ZN_HOME = hostile;
  const err = captureStderr(t);
  const v = await deps.loadVault({ environmentHome: true });
  const c = client.createClient({});
  try {
    assert.deepEqual(await v.status(), { daemon: 'custom' });
    assert.deepEqual(await c.status(), { daemon: 'custom' });
  } finally { v.close(); c.close(); err.restore(); }
  assert.equal(err.text(), '', 'nothing printed on the terminal path');
});

test('normal path: ZN_HOME unset or naming the account folder uses the account vault and prints nothing', async (t) => {
  const { account, own } = homes(t);
  await fakeDaemon(t, own, 'account');
  const homeBefore = process.env.HOME;
  const profileBefore = process.env.USERPROFILE;
  process.env.HOME = account;
  process.env.USERPROFILE = account;
  t.after(() => {
    if (homeBefore === undefined) delete process.env.HOME; else process.env.HOME = homeBefore;
    if (profileBefore === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = profileBefore;
  });
  const err = captureStderr(t);
  for (const zh of [undefined, own]) {
    if (zh === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = zh;
    const v = await deps.loadVault();
    try { assert.deepEqual(await v.status(), { daemon: 'account' }); } finally { v.close(); }
  }
  err.restore();
  assert.equal(err.text(), '');
});

test('the approval channel and the hook client name the same account folder', (t) => {
  const { own } = homes(t);
  assert.equal(client.accountHome(), own);
});
