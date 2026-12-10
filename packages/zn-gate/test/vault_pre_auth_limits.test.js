'use strict';
/*
 * The vault daemon limits what an unauthenticated connection can do: a handshake deadline, a small message bound
 * before the handshake, and a cap on connections that have not authenticated. Authenticated clients are unaffected.
 * Hermetic: a temporary ZN_HOME and fake values only.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'znpa-'));
process.env.ZN_HOME = HOME;
process.env.ZN_KEYCHAIN_BACKEND = 'passphrase';

const keychain = require('../lib/vault/keychain');
const daemon = require('../lib/vault/daemon');
const clientMod = require('../lib/vault/client');

const FAKE = 'zn_test_fake_value_0000';
const PASS = 'correct horse battery staple';
let srv = null;
let identity = null;

function connect() {
  const ep = clientMod.endpoint({});
  return new Promise((resolve, reject) => {
    const s = net.createConnection(ep.address, () => resolve(s));
    s.on('error', () => {});
    s.once('error', reject);
  });
}
const closed = (s, ms) => new Promise((resolve) => {
  if (s.destroyed) return resolve(true);
  const t = setTimeout(() => resolve(false), ms);
  s.on('close', () => { clearTimeout(t); resolve(true); });
});
const start = (extra) => daemon.serve(Object.assign({ identity, ttlMs: 60000, idleMs: 60000, confirm: async () => true }, extra));

test.before(async () => {
  identity = (await keychain.initIdentity({ passphrase: PASS, workFactor: 10 })).identity;
});
test.afterEach(async () => {
  if (srv) { await srv.close(); srv = null; }
});
test.after(() => { fs.rmSync(HOME, { recursive: true, force: true }); });

test('a client that connects and never speaks is closed at the handshake deadline', async () => {
  srv = await start({ handshakeMs: 300 });
  const s = await connect();
  assert.equal(await closed(s, 5000), true);
});

test('a message over the pre-auth bound closes the connection', async () => {
  srv = await start({ handshakeMs: 20000 });
  const s = await connect();
  s.write('x'.repeat(8 * 1024));
  assert.equal(await closed(s, 2000), true);
});

test('the 33rd idle unauthenticated connection is closed, a real client still authenticates', async () => {
  srv = await start({ handshakeMs: 20000 });
  // An authenticated client does not count against the cap.
  const c = clientMod.createClient({});
  const tok = await c.mapToken('/work/app', 'TOKEN', FAKE);
  const idle = [];
  for (let i = 0; i < 32; i++) idle.push(await connect());
  const extra = await connect();
  assert.equal(await closed(extra, 3000), true, 'the 33rd connection is closed at once');
  assert.ok(idle.every((s) => !s.destroyed), 'the first 32 are still open');
  assert.equal(await c.resolve('/work/app', tok, { destination: 'write_ignored' }), FAKE);
  c.close();
  for (const s of idle) s.destroy();
});

test('a connection that authenticates in time is not closed by the deadline', async () => {
  srv = await start({ handshakeMs: 300 });
  const c = clientMod.createClient({});
  const tok = await c.mapToken('/work/app', 'TOKEN', FAKE);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(await c.resolve('/work/app', tok, { destination: 'write_ignored' }), FAKE);
  c.close();
});
