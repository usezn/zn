'use strict';
/* zn vault status names the kind of key the vault file is encrypted to. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { keyKind, runVaultCommand } = require('../lib/vault/cli');

const HYBRID = 'age1pq1' + 'q'.repeat(40);
const X25519 = 'age1' + 'q'.repeat(58);

test('keyKind reads the recipient prefix', () => {
  assert.equal(keyKind(HYBRID), 'hybrid');
  assert.equal(keyKind(X25519), 'x25519');
  assert.equal(keyKind(undefined), 'unknown');
  assert.equal(keyKind(''), 'unknown');
  assert.equal(keyKind('ssh-ed25519 AAAA'), 'unknown');
});

async function statusFor(t, recipient) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-kind-'));
  const saved = { ZN_HOME: process.env.ZN_HOME };
  process.env.ZN_HOME = path.join(home, '.zn');
  fs.mkdirSync(path.join(home, '.zn', 'vault'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(home, '.zn', 'vault', 'keychain.json'),
    JSON.stringify({ v: 1, backend: 'passphrase', recipient, created: 'x' }), { mode: 0o600 });
  t.after(() => {
    if (saved.ZN_HOME === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = saved.ZN_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const lines = [];
  const orig = process.stdout.write;
  process.stdout.write = (s) => { lines.push(String(s)); return true; };
  let code;
  try { code = await runVaultCommand(['vault', 'status']); } finally { process.stdout.write = orig; }
  return { code, text: lines.join('') };
}

test('zn vault status prints the key kind for a hybrid vault', async (t) => {
  const r = await statusFor(t, HYBRID);
  assert.equal(r.code, 0);
  assert.match(r.text, /^Vault: /);
  assert.match(r.text, /\nKey: hybrid \(ML-KEM-768 \+ X25519\)\n$/);
});

test('zn vault status prints the key kind for an X25519-only vault', async (t) => {
  const r = await statusFor(t, X25519);
  assert.equal(r.code, 0);
  assert.match(r.text, /\nKey: X25519 only \(made by an older version\)\n$/);
});
