'use strict';
/**
 * What the vault refuses around a confirmation: a program or a secret that is not there, one that changes while the
 * person is being asked, and requests that name nothing valid. Fake values only; the vault runs against a temporary ZN_HOME.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'znchk-'));
process.env.ZN_HOME = HOME;
process.env.ZN_KEYCHAIN_BACKEND = 'passphrase';

const keychain = require('../lib/vault/keychain');
const daemon = require('../lib/vault/daemon');
const clientMod = require('../lib/vault/client');
const exe = require('../lib/exe');

const PROJECT = '/work/app';
const fake = () => 'fake-' + crypto.randomBytes(12).toString('hex');
const meta = { mode: 'env', allowCommands: ['tool'] };
const asked = [];
let duringConfirm = null;
let srv = null;
let c = null;
let other = null;

/* A file of its own for each test, so that one test cannot change what another one approved. */
function program(name) {
  const file = path.join(HOME, name);
  fs.writeFileSync(file, 'first version of ' + name + '\n', { mode: 0o755 });
  return file;
}
const refuses = (code, text) => (e) => {
  assert.equal(e.code, code, e.message);
  assert.match(e.message, text);
  return true;
};
/* Runs `change` once, while the person is being asked, and checks that they were asked. */
async function whileAsking(change, run) {
  let done = false;
  duringConfirm = async () => { if (!done) { done = true; await change(); } };
  try { await run(); } finally { duringConfirm = null; }
  assert.ok(done, 'the change happened while the person was being asked');
}
async function notAsked(run) {
  const before = asked.length;
  await run();
  assert.equal(asked.length, before, 'nobody is asked about it');
}

test.before(async () => {
  const { identity } = await keychain.initIdentity({ passphrase: 'correct horse battery staple', workFactor: 10 });
  srv = await daemon.serve({ identity, ttlMs: 60000, idleMs: 60000, confirm: async (req) => { asked.push(req); if (duringConfirm) await duringConfirm(req); return true; } });
  c = clientMod.createClient({});
  other = clientMod.createClient({});
});
test.after(async () => {
  if (c) c.close();
  if (other) other.close();
  if (srv) await srv.close();
  fs.rmSync(HOME, { recursive: true, force: true });
});

const record = (secret, file, fp) => c.call('recordApproval', [PROJECT, secret, 'tool', file, fp]);
const approved = (secret, file, fp) => c.call('isApproved', [PROJECT, secret, 'tool', file, fp]);

test('a program that is not there, or is not the file that was opened, is refused before anybody is asked', async () => {
  await c.setSecret('CHK_PROGRAM', fake(), meta);
  const file = program('tool-a');
  await notAsked(async () => {
    await assert.rejects(record('CHK_PROGRAM', path.join(HOME, 'missing')), refuses('ZN_NOT_FOUND', /command not found: tool/));
    await assert.rejects(record('CHK_PROGRAM', file, 'another file'), refuses('ZN_POLICY_DENIED', /changed while it was being checked/));
  });
  assert.equal(await record('CHK_PROGRAM', file, exe.fingerprint(file)), true);
  assert.equal(await approved('CHK_PROGRAM', file, exe.fingerprint(file)), true);
  assert.equal(await approved('CHK_PROGRAM', file, 'another file'), false);
});

test('a program that changes while the person is being asked is not approved', async () => {
  await c.setSecret('CHK_SWAP', fake(), meta);
  const file = program('tool-b');
  await whileAsking(() => fs.writeFileSync(file, 'a second and longer version\n'), () =>
    assert.rejects(record('CHK_SWAP', file), refuses('ZN_POLICY_DENIED', /executable changed while waiting for confirmation/)));
  assert.equal(await approved('CHK_SWAP', file), false);
});

test('a secret that does not exist, or is removed while the person is being asked, gets no approval', async () => {
  const file = program('tool-c');
  await notAsked(() => assert.rejects(record('CHK_NOBODY', file), refuses('ZN_NOT_FOUND', /no secret named CHK_NOBODY/)));
  await c.setSecret('CHK_REMOVED', fake(), meta);
  await whileAsking(() => other.removeSecret('CHK_REMOVED'), () =>
    assert.rejects(record('CHK_REMOVED', file), refuses('ZN_NOT_FOUND', /no secret named CHK_REMOVED/)));
});

test('a name that is not a secret name or a program name is refused', async () => {
  const file = program('tool-d');
  await c.setSecret('CHK_NAMES', fake(), meta);
  await notAsked(async () => {
    await assert.rejects(c.call('recordApproval', [PROJECT, 'CHK:NAMES', 'tool', file]), refuses('ZN_POLICY_DENIED', /invalid secret name/));
    await assert.rejects(c.call('recordApproval', [PROJECT, 'CHK_NAMES', 'tool:x', file]), refuses('ZN_POLICY_DENIED', /invalid command name/));
  });
});

test('a policy change says no when the secret goes away, or its policy narrows, while the person is being asked', async () => {
  await c.setSecret('CHK_POLICY', fake(), meta);
  await whileAsking(() => other.removeSecret('CHK_POLICY'), () =>
    assert.rejects(c.updateSecretMeta('CHK_POLICY', { allowCommands: ['tool', 'second'] }), refuses('ZN_NOT_FOUND', /no secret named CHK_POLICY/)));
  await c.setSecret('CHK_NARROWED', fake(), { mode: 'env', allowCommands: ['tool', 'second'] });
  // The person was asked about `third` only; `second` is taken away meanwhile and must not come back unseen.
  await whileAsking(() => other.updateSecretMeta('CHK_NARROWED', { allowCommands: ['tool'] }), () =>
    assert.rejects(c.updateSecretMeta('CHK_NARROWED', { allowCommands: ['tool', 'second', 'third'] }), refuses('ZN_POLICY_DENIED', /policy changed while waiting/)));
  const now = (await c.listSecrets()).find((s) => s.name === 'CHK_NARROWED');
  assert.deepEqual(now.allowCommands, ['tool']);
});

test('writing secrets to a file needs a full path and names of secrets that exist', async () => {
  await c.setSecret('CHK_FILE', fake(), meta);
  const file = path.join(HOME, 'out.env');
  await notAsked(async () => {
    for (const bad of ['', 'relative.env', 7, path.join(HOME, 'x'.repeat(4097))]) {
      await assert.rejects(c.confirmFileWrite(PROJECT, bad, ['CHK_FILE'], 'x'), refuses('ZN_POLICY_DENIED', /invalid file path/));
    }
    await assert.rejects(c.confirmFileWrite(PROJECT, file, ['not a name'], 'x'), refuses('ZN_POLICY_DENIED', /no secret names/));
    await assert.rejects(c.confirmFileWrite(PROJECT, file, ['CHK_FILE', 'CHK_ABSENT'], 'x'), refuses('ZN_NOT_FOUND', /no secret named CHK_ABSENT/));
  });
  assert.equal(await c.confirmFileWrite(PROJECT, file, ['CHK_FILE'], 'x'), true);
});

test('an approval of an unknown kind, a placeholder that is not one, and a text over the limit are refused', async () => {
  await notAsked(async () => {
    await assert.rejects(c.confirmApproval('other', PROJECT, 'x'), refuses('ZN_POLICY_DENIED', /unknown approval/));
    await assert.rejects(c.adoptToken(PROJECT, 'not a placeholder', 'CHK_ADOPT', meta), refuses('ZN_POLICY_DENIED', /invalid token/));
  });
  await assert.rejects(c.maskSpans(PROJECT, ['a'.repeat(16 * 1024 * 1024), 'b']), refuses('ZN_POLICY_DENIED', /text too long/));
});

test('a value kept as a backup is only given back as a backup', async () => {
  // The name has the shape of a backup, but the value was stored as an ordinary secret.
  const name = 'ENVBAK_X0A1B2C3DD202612290001';
  await c.setSecret(name, fake(), meta);
  await notAsked(() => assert.rejects(c.readBackup(PROJECT, name, '.env'), refuses('ZN_NOT_FOUND', /not found/)));
});

test('an export that only verifies the log does not carry its lines', async () => {
  const only = await c.call('auditExport', [{ verifyOnly: true }]);
  assert.equal(only.ok, true);
  assert.deepEqual(Object.keys(only).sort(), ['bytes', 'ok', 'records', 'sha256']);
  assert.equal(only.bytes, fs.statSync(path.join(HOME, 'audit.jsonl')).size);
});
