'use strict';
/* zn unlock on a vault that is already unlocked: a current vault is a no-op that succeeds; an older one is restarted. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { unlockCmd, isOutdatedVault, unlockedLine, restartIfOutdated, ALREADY_UNLOCKED } = require('../lib/vault/cli');
const VERSION = require('../package.json').version;

const FEATURES = ['resolve-policy', 'capabilities'];
const fakeClient = (status) => () => ({ status: async () => status, close() {} });

function capture(fn) {
  const lines = [];
  const orig = process.stdout.write;
  process.stdout.write = (c) => { lines.push(String(c)); return true; };
  return fn().then((v) => { process.stdout.write = orig; return { v, text: lines.join('') }; }, (e) => { process.stdout.write = orig; throw e; });
}

test('unlock on a current unlocked vault says so and exits 0 without asking for the passphrase', async () => {
  let asked = 0;
  const r = await capture(() => unlockCmd(['unlock'], {
    agent: null, clientFactory: fakeClient({ unlocked: true, features: FEATURES, version: VERSION }),
    getPassphrase: async () => { asked += 1; return 'fake-pass-12345'; },
  }));
  assert.equal(r.v, 0);
  assert.equal(asked, 0);
  assert.ok(r.text.includes(ALREADY_UNLOCKED));
  assert.ok(!r.text.includes('fake-pass-12345'));
});

test('unlock --foreground on an unlocked vault still refuses', async () => {
  await assert.rejects(unlockCmd(['unlock', '--foreground'], {
    agent: null, clientFactory: fakeClient({ unlocked: true, features: FEATURES, version: VERSION }),
  }), (err) => err.message === ALREADY_UNLOCKED);
});

test('a vault from an older version is outdated, even with every feature', () => {
  assert.equal(isOutdatedVault({ unlocked: true, features: FEATURES, version: '0.0.1' }), true);
  assert.equal(isOutdatedVault({ unlocked: true, features: FEATURES, version: VERSION }), false);
  assert.equal(isOutdatedVault({ unlocked: true, features: FEATURES, version: '999.0.0' }), false);
  assert.equal(isOutdatedVault({ unlocked: true, features: FEATURES, version: 'not-a-version' }), false);
  assert.equal(isOutdatedVault({ unlocked: true, features: FEATURES }), false);
  assert.equal(isOutdatedVault({ unlocked: true, features: FEATURES, version: '1.9.0' }), isOutdatedVault({ unlocked: true, features: FEATURES, version: '1.9.0-rc.1' }));
});

test('restartIfOutdated locks and waits for an older vault, and never prints a passphrase', async () => {
  const said = [];
  let locked = 0;
  let verified = 0;
  const restarted = await restartIfOutdated({
    clientFactory: fakeClient({ unlocked: true, features: FEATURES, version: '0.0.1', pid: 4242 }),
    out: (s) => said.push(s), lock: async () => { locked += 1; }, verify: async () => { verified += 1; },
    isAlive: () => false,
  });
  assert.equal(restarted, true);
  assert.equal(locked, 1);
  assert.equal(verified, 1);
  assert.deepEqual(said, ['The running vault is from an older zn-gate (0.0.1); restarting it.']);
});

test('zn vault status flags a vault from an older version', () => {
  assert.match(unlockedLine({ backend: 'passphrase' }, { expiresAt: 'T', features: FEATURES, version: '0.0.1' }), /zn-gate 0\.0\.1\), outdated: restart with/);
});
