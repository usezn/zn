'use strict';
/*
 * The vault client must fail closed. Each bad reply from the daemon ends the call as a refusal, no request or
 * secret is sent after a failed handshake, and nothing the daemon returns is trusted before it proves itself.
 * A fake daemon on a temporary unix socket plays every case; the endpoint rules and the default-client facade
 * are checked as well. Fictitious values only.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const vault = require('../lib/vault/client');
const messages = require('../lib/messages');

const UNIX = { skip: process.platform === 'win32' };
const KEY_HEX = 'c'.repeat(64);
const KEY = Buffer.from(KEY_HEX, 'hex');
const SERVER_NONCE = 'd'.repeat(32);
const FAKE_SECRET = 'fake-secret-value-0000';

// A daemon on a temporary socket. `script(msg, reply, state)` decides what each line gets; the lines it received
// are kept in `seen`.
function startDaemon(t, script, { writeKey = true } = {}) {
  const home = tempDir(t, 'zvc-');
  fs.mkdirSync(path.join(home, 'run'), { recursive: true, mode: 0o700 });
  const ep = vault.endpoint({ home });
  if (writeKey) fs.writeFileSync(ep.keyFile, KEY_HEX, { mode: 0o600 });
  const seen = [];
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    let data = '';
    const state = {};
    socket.on('data', (c) => {
      data += c;
      let nl;
      while ((nl = data.indexOf('\n')) >= 0) {
        const msg = JSON.parse(data.slice(0, nl));
        data = data.slice(nl + 1);
        seen.push(msg);
        const reply = (obj) => { if (!socket.destroyed) socket.write(typeof obj === 'string' ? obj : JSON.stringify(obj) + '\n'); };
        script(msg, reply, state, socket);
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(ep.address, () => {
      const client = vault.createClient({ home });
      t.after(() => new Promise((done) => {
        client.close();
        for (const s of sockets) s.destroy();
        server.close(() => done());
      }));
      resolve({ home, ep, seen, client, server });
    });
  });
}

function goodHello(msg, over = {}) {
  return Object.assign({ ok: true, v: vault.PROTOCOL, nonce: SERVER_NONCE, proof: vault.hmac(KEY, 'zn-server', msg.nonce, SERVER_NONCE) }, over);
}

// The call must end as a refusal that says the vault did not answer, never with a value.
async function assertUnanswered(promise, detail) {
  let value;
  let err = null;
  try { value = await promise; } catch (e) { err = e; }
  assert.ok(err, 'the call must fail, it returned ' + JSON.stringify(value));
  assert.equal(err.code, 'ZN_LOCKED');
  assert.equal(err.message, messages.vaultNotAnswering(detail));
  assert.equal(err.vaultUnanswered, true);
  assert.ok(!String(err.message).includes(FAKE_SECRET));
}

test('a reply larger than the limit ends the connection as locked and returns nothing', UNIX, async (t) => {
  const d = await startDaemon(t, (msg, reply) => {
    if (msg.op === 'hello') reply('a'.repeat(64 * 1024 * 1024 + 1)); // no newline: the line never completes
  });
  await assertUnanswered(d.client.resolve('/p', '__ZN_API_1__', { destination: 'bash_local' }), 'oversized reply');
  assert.deepEqual(d.seen.map((m) => m.op), ['hello'], 'nothing but the hello was sent');
});

test('a reply that is not JSON ends the connection as locked and returns nothing', UNIX, async (t) => {
  const d = await startDaemon(t, (msg, reply) => {
    if (msg.op === 'hello') reply('this is not json\n');
  });
  await assertUnanswered(d.client.resolve('/p', '__ZN_API_1__', { destination: 'bash_local' }), 'bad reply');
  assert.deepEqual(d.seen.map((m) => m.op), ['hello']);
});

test('a reply that is not JSON after the handshake fails the connection and drops the pending call', UNIX, async (t) => {
  const d = await startDaemon(t, (msg, reply) => {
    if (msg.op === 'hello') reply(goodHello(msg));
    else if (msg.op === 'auth') reply({ ok: true });
    else reply('{"id": 1, "ok": tru\n');
  });
  await assertUnanswered(d.client.status(), 'bad reply');
});

for (const [name, over] of [
  ['an unsupported protocol version', { v: 99 }],
  ['no protocol version', { v: undefined }],
  ['a reply that is not ok', { ok: false }],
  ['a nonce of the wrong length', { nonce: 'd'.repeat(31) }],
  ['a nonce that is not hexadecimal', { nonce: 'z'.repeat(32) }],
  ['no nonce', { nonce: undefined }],
  ['no proof', { proof: undefined }],
  ['a proof of the wrong length', { proof: 'ab' }],
  ['a proof made with another key', { proof: 'e'.repeat(64) }],
]) {
  test('handshake with ' + name + ' is refused before any request is sent', UNIX, async (t) => {
    const d = await startDaemon(t, (msg, reply) => {
      if (msg.op === 'hello') reply(goodHello(msg, over));
    });
    await assert.rejects(
      d.client.setSecret('FAKE_KEY', FAKE_SECRET, {}),
      (err) => {
        assert.equal(err.code, 'ZN_POLICY_DENIED');
        assert.equal(err.message, 'vault daemon failed authentication');
        return true;
      });
    assert.deepEqual(d.seen.map((m) => m.op), ['hello'], 'the client sent no proof and no request to an unproven daemon');
    assert.ok(!JSON.stringify(d.seen).includes(FAKE_SECRET), 'the secret was never sent');
  });
}

test('a hello reply of null is refused', UNIX, async (t) => {
  const d = await startDaemon(t, (msg, reply) => {
    if (msg.op === 'hello') reply('null\n');
  });
  await assert.rejects(d.client.status(), (err) => err.code === 'ZN_POLICY_DENIED' && err.message === 'vault daemon failed authentication');
  assert.deepEqual(d.seen.map((m) => m.op), ['hello']);
});

for (const [name, answer] of [['not ok', { ok: false }], ['null', 'null\n']]) {
  test('a vault that refuses this client (' + name + ') fails with the refusal and receives no request', UNIX, async (t) => {
    const d = await startDaemon(t, (msg, reply) => {
      if (msg.op === 'hello') reply(goodHello(msg));
      else if (msg.op === 'auth') reply(answer);
    });
    await assert.rejects(
      d.client.setSecret('FAKE_KEY', FAKE_SECRET, {}),
      (err) => {
        assert.equal(err.code, 'ZN_POLICY_DENIED');
        assert.equal(err.message, 'vault refused this client');
        return true;
      });
    assert.deepEqual(d.seen.map((m) => m.op), ['hello', 'auth']);
    assert.ok(!JSON.stringify(d.seen).includes(FAKE_SECRET), 'the secret was never sent');
    assert.equal(d.client.conn, null, 'a refused connection is not kept');
  });
}

test('the client answers the daemon with the proof of the key it read, never the key', UNIX, async (t) => {
  const d = await startDaemon(t, (msg, reply) => {
    if (msg.op === 'hello') reply(goodHello(msg));
    else if (msg.op === 'auth') reply({ ok: true });
    else reply({ id: msg.id, ok: true, result: { unlocked: true } });
  });
  assert.deepEqual(await d.client.status(), { unlocked: true });
  const auth = d.seen.find((m) => m.op === 'auth');
  const hello = d.seen.find((m) => m.op === 'hello');
  assert.equal(auth.proof, vault.hmac(KEY, 'zn-client', SERVER_NONCE, hello.nonce));
  assert.ok(!JSON.stringify(d.seen).includes(KEY_HEX));
});

test('an error answer from the daemon is surfaced with its own code and message', UNIX, async (t) => {
  const d = await startDaemon(t, (msg, reply) => {
    if (msg.op === 'hello') reply(goodHello(msg));
    else if (msg.op === 'auth') reply({ ok: true });
    else if (msg.args[1] === '__ZN_API_1__') reply({ id: msg.id, ok: false, error: { code: 'ZN_POLICY_DENIED', message: 'no' } });
    else reply({ id: msg.id, ok: false });
  });
  await assert.rejects(d.client.resolve('/p', '__ZN_API_1__', {}), (err) => err.code === 'ZN_POLICY_DENIED' && err.message === 'no');
  await assert.rejects(d.client.resolve('/p', '__ZN_API_2__', {}), (err) => err.code === 'ZN_ERROR' && err.message === 'vault error');
});

test('an answer for a request that was never made is ignored', UNIX, async (t) => {
  const d = await startDaemon(t, (msg, reply) => {
    if (msg.op === 'hello') reply(goodHello(msg));
    else if (msg.op === 'auth') reply({ ok: true });
    else {
      reply({ id: 9999, ok: true, result: FAKE_SECRET });
      reply('null\n');
      reply({ id: msg.id, ok: true, result: 'real' });
    }
  });
  assert.equal(await d.client.status(), 'real');
});

test('a missing session key means the vault is not running, and the client never connects', UNIX, async (t) => {
  const d = await startDaemon(t, () => {}, { writeKey: false });
  await assert.rejects(d.client.status(), (err) => err.code === 'ZN_LOCKED' && err.vaultNotRunning === true);
  assert.equal(d.seen.length, 0);
});

test('a session key that is not 64 hexadecimal characters is refused', UNIX, async (t) => {
  const d = await startDaemon(t, () => {}, { writeKey: false });
  fs.writeFileSync(d.ep.keyFile, 'not-a-key', { mode: 0o600 });
  await assertUnanswered(d.client.status(), 'bad session key');
  assert.equal(d.seen.length, 0);
});

// Endpoint rules

test('on Windows the address is a named pipe derived from the lowercased home', () => {
  const real = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    const home = path.resolve('FakeHome', 'ZnDir');
    const a = vault.endpoint({ home });
    const tag = crypto.createHash('sha256').update('zn-pipe\0' + home.toLowerCase()).digest('hex').slice(0, 24);
    assert.equal(a.address, '\\\\.\\pipe\\zn-vault-' + tag);
    assert.equal(a.unix, false);
    assert.equal(a.keyFile, path.join(home, 'run', 'session.key'));
    assert.match(a.address, /^\\\\\.\\pipe\\zn-vault-[0-9a-f]{24}$/);
    // Same home, different letter case: the same pipe. Another home: another pipe.
    assert.equal(vault.endpoint({ home: home.toUpperCase() }).address, a.address);
    assert.notEqual(vault.endpoint({ home: path.resolve('OtherHome') }).address, a.address);
    // A long home is fine for a pipe: the 100-byte limit is for unix sockets.
    assert.equal(vault.endpoint({ home: path.resolve('x'.repeat(200)) }).unix, false);
  } finally {
    Object.defineProperty(process, 'platform', { value: real });
  }
});

test('a unix socket path of up to 100 bytes is accepted, one byte more is refused', { skip: process.platform === 'win32' }, () => {
  const tail = path.join('run', 'vault.sock');
  const base = path.resolve('/zn-home-');
  const pad = (n) => base + 'h'.repeat(n - Buffer.byteLength(base + path.sep + tail));
  const at100 = pad(100);
  const ok = vault.endpoint({ home: at100 });
  assert.equal(Buffer.byteLength(ok.address), 100);
  assert.equal(ok.unix, true);
  assert.equal(ok.address, path.join(at100, 'run', 'vault.sock'));
  const over = pad(101);
  assert.throws(() => vault.endpoint({ home: over }), (err) => {
    assert.equal(err.code, 'ZN_POLICY_DENIED');
    assert.equal(err.message, 'socket path too long (' + path.join(over, 'run', 'vault.sock') + '); set ZN_HOME to a shorter directory');
    return true;
  });
});

test('the limit counts bytes, not characters', { skip: process.platform === 'win32' }, () => {
  const tail = path.join('run', 'vault.sock');
  const base = path.resolve('/zn-home-');
  // 40 two-byte characters are 40 characters but 80 bytes: the path is over 100 bytes with fewer than 100 characters.
  const home = base + 'é'.repeat(40);
  const address = path.join(home, tail);
  assert.ok(address.length < 100 && Buffer.byteLength(address) > 100);
  assert.throws(() => vault.endpoint({ home }), (err) => err.code === 'ZN_POLICY_DENIED');
});

test('a connection to a path that is too long fails the call before it connects', { skip: process.platform === 'win32' }, async () => {
  const client = vault.createClient({ home: path.resolve('/zn-home-' + 'h'.repeat(120)) });
  await assert.rejects(client.status(), (err) => err.code === 'ZN_POLICY_DENIED' && /socket path too long/.test(err.message));
});

test('hmac and safeEqualHex: only an exact lowercase hexadecimal match is equal', () => {
  const a = vault.hmac(KEY, 'zn-server', 'x', 'y');
  assert.equal(vault.safeEqualHex(a, a), true);
  assert.equal(vault.safeEqualHex(a.toUpperCase(), a), false, 'the first argument must be lowercase hexadecimal');
  assert.equal(vault.safeEqualHex(a, a.slice(1)), false);
  assert.equal(vault.safeEqualHex(a, undefined), false);
  assert.equal(vault.safeEqualHex(undefined, undefined), false);
  assert.equal(vault.safeEqualHex('zz', 'zz'), false);
  assert.notEqual(vault.hmac(KEY, 'a', 'b'), vault.hmac(KEY, 'ab'));
});

// Default-client facade

test('the module functions send each operation to the daemon through the shared client', UNIX, async (t) => {
  const home = tempDir(t, 'zvf-');
  const realHome = process.env.ZN_HOME;
  process.env.ZN_HOME = home;
  const d = await (async () => {
    fs.mkdirSync(path.join(home, 'run'), { recursive: true, mode: 0o700 });
    const ep = vault.endpoint({ home });
    fs.writeFileSync(ep.keyFile, KEY_HEX, { mode: 0o600 });
    const seen = [];
    const server = net.createServer((socket) => {
      socket.on('error', () => {});
      let data = '';
      socket.on('data', (c) => {
        data += c;
        let nl;
        while ((nl = data.indexOf('\n')) >= 0) {
          const msg = JSON.parse(data.slice(0, nl));
          data = data.slice(nl + 1);
          if (msg.op === 'hello') socket.write(JSON.stringify(goodHello(msg)) + '\n');
          else if (msg.op === 'auth') socket.write(JSON.stringify({ ok: true }) + '\n');
          else {
            seen.push({ op: msg.op, args: msg.args });
            const result = msg.op === 'maskSpans' ? { spans: [[{ start: 0, end: 3 }]] } : { echoed: msg.op };
            socket.write(JSON.stringify({ id: msg.id, ok: true, result }) + '\n');
          }
        }
      });
    });
    await new Promise((resolve) => server.listen(ep.address, resolve));
    return { server, seen };
  })();
  t.after(() => new Promise((done) => {
    vault.close();
    if (realHome === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = realHome;
    d.server.close(() => done());
    d.server.closeAllConnections && d.server.closeAllConnections();
  }));

  const claim = { agent: 'fake-agent', tool: 'fake-tool' };
  assert.deepEqual(await vault.mapToken('/p', 'API', 'fake-value'), { echoed: 'mapToken' });
  assert.deepEqual(await vault.resolve('/p', '__ZN_API_1__', { destination: 'bash_local' }), { echoed: 'resolve' });
  assert.deepEqual(await vault.resolve('/p', '__ZN_API_1__'), { echoed: 'resolve' });
  assert.deepEqual(await vault.setSecret('FAKE_KEY', 'fake-value', { mode: 'run' }), { echoed: 'setSecret' });
  assert.deepEqual(await vault.listSecrets(), { echoed: 'listSecrets' });
  assert.deepEqual(await vault.listSecrets({ effective: true }), { echoed: 'listSecrets' });
  assert.deepEqual(await vault.removeSecret('FAKE_KEY'), { echoed: 'removeSecret' });
  assert.deepEqual(await vault.maskInfo('/p', claim), { echoed: 'maskInfo' });
  assert.deepEqual(await vault.maskSpans('/p', ['abc'], claim), [[{ start: 0, end: 3 }]]);
  assert.deepEqual(await vault.exactValues('/p'), { echoed: 'exactValues' });
  assert.deepEqual(await vault.audit({ secret: 'FAKE_KEY', decision: 'allow' }), { echoed: 'audit' });
  assert.deepEqual(await vault.updateSecretMeta('FAKE_KEY', { mode: 'run' }), { echoed: 'updateSecretMeta' });
  assert.deepEqual(await vault.isApproved('/p', 'FAKE_KEY', 'node', { real: process.execPath, fp: 'fake-fp' }), { echoed: 'isApproved' });
  assert.deepEqual(await vault.recordApproval('/p', 'FAKE_KEY', 'node', { real: process.execPath }), { echoed: 'recordApproval' });
  assert.deepEqual(await vault.confirmFileWrite('/p', 'out.txt', ['FAKE_KEY'], 'render'), { echoed: 'confirmFileWrite' });
  assert.deepEqual(await vault.confirmApproval('kind', '/p', 'summary'), { echoed: 'confirmApproval' });
  assert.deepEqual(await vault.adoptToken('/p', '__ZN_API_1__', 'FAKE_KEY', { mode: 'run' }), { echoed: 'adoptToken' });
  assert.deepEqual(await vault.sameSecretValue('FAKE_KEY', 'fake-value'), { echoed: 'sameSecretValue' });
  assert.deepEqual(await vault.readBackup('/p', 'FAKE_KEY', '.env'), { echoed: 'readBackup' });
  assert.deepEqual(await vault.status(), { echoed: 'status' });
  assert.equal(await vault.isUnlocked(), true);
  assert.deepEqual(await vault.lock(), { echoed: 'lock' });
  assert.deepEqual(await vault.auditVerify(), { echoed: 'auditVerify' });

  const byOp = (op) => d.seen.filter((m) => m.op === op);
  assert.deepEqual(byOp('mapToken')[0].args, ['/p', 'API', 'fake-value']);
  assert.deepEqual(byOp('resolve')[0].args, ['/p', '__ZN_API_1__', { destination: 'bash_local' }]);
  assert.deepEqual(byOp('resolve')[1].args, ['/p', '__ZN_API_1__', {}], 'no options: an empty object, not undefined');
  assert.deepEqual(byOp('setSecret')[0].args, ['FAKE_KEY', 'fake-value', { mode: 'run' }]);
  assert.deepEqual(byOp('listSecrets')[0].args, []);
  assert.deepEqual(byOp('listSecrets')[1].args, [{ effective: true }]);
  assert.deepEqual(byOp('removeSecret')[0].args, ['FAKE_KEY']);
  assert.deepEqual(byOp('maskInfo')[0].args, ['/p', claim]);
  assert.deepEqual(byOp('maskSpans')[0].args, ['/p', ['abc'], claim]);
  assert.deepEqual(byOp('exactValues')[0].args, ['/p', { purpose: 'mask' }]);
  assert.deepEqual(byOp('audit')[0].args, [{ secret: 'FAKE_KEY', decision: 'allow' }]);
  assert.deepEqual(byOp('updateSecretMeta')[0].args, ['FAKE_KEY', { mode: 'run' }]);
  assert.deepEqual(byOp('isApproved')[0].args, ['/p', 'FAKE_KEY', 'node', fs.realpathSync(process.execPath), 'fake-fp']);
  assert.equal(byOp('recordApproval')[0].args[2], 'node');
  assert.equal(byOp('recordApproval')[0].args[4], null, 'no fingerprint given: null');
  assert.deepEqual(byOp('confirmFileWrite')[0].args, ['/p', 'out.txt', ['FAKE_KEY'], 'render']);
  assert.deepEqual(byOp('confirmApproval')[0].args, ['kind', '/p', 'summary']);
  assert.deepEqual(byOp('adoptToken')[0].args, ['/p', '__ZN_API_1__', 'FAKE_KEY', { mode: 'run' }]);
  assert.deepEqual(byOp('sameSecretValue')[0].args, ['FAKE_KEY', 'fake-value']);
  assert.deepEqual(byOp('readBackup')[0].args, ['/p', 'FAKE_KEY', '.env']);
  assert.deepEqual(byOp('lock')[0].args, []);

  // One connection served all of it, and close() lets the next call connect again.
  const first = vault.status();
  vault.close();
  await first.catch(() => {});
  assert.deepEqual(await vault.status(), { echoed: 'status' });
});

test('the module functions fail as locked when no daemon runs', UNIX, async (t) => {
  const home = tempDir(t, 'zvn-');
  const realHome = process.env.ZN_HOME;
  process.env.ZN_HOME = home;
  t.after(() => { vault.close(); if (realHome === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = realHome; });
  await assert.rejects(vault.resolve('/p', '__ZN_API_1__'), (err) => err.code === 'ZN_LOCKED' && err.vaultNotRunning === true);
  assert.equal(await vault.isUnlocked(), false);
  vault.close();
  vault.close(); // closing twice is harmless
});
