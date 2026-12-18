'use strict';

process.env.ZN_STATS = 'off';

// A pattern read after a cd (cd ~/keys && cat priv*) is expanded in the folder the cd leads to, so it is refused exactly as the
// same pattern written with that folder in front (cat ~/keys/priv*). Fake folders, fake keys and fake values only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const policy = require('../lib/hooks/policy');
const { tempDir } = require('./helpers/tmp');

const FAKE_PRIVATE = '-----BEGIN ' + 'PRIVATE KEY-----\nRkFLRS1LRVktRk9SLVRFU1RT\n-----END ' + 'PRIVATE KEY-----\n';
const FAKE_CERT = '-----BEGIN ' + 'CERTIFICATE-----\nRkFLRS1DRVJULUZPUi1URVNUUw==\n-----END ' + 'CERTIFICATE-----\n';

function layout(t) {
  const home = tempDir(t, 'zn-cdglob-');
  const proj = path.join(home, 'proj');
  const keys = path.join(home, 'keys');
  fs.mkdirSync(path.join(proj, 'docs'), { recursive: true });
  fs.mkdirSync(keys, { recursive: true });
  fs.mkdirSync(path.join(home, '.aws'), { recursive: true });
  fs.writeFileSync(path.join(keys, 'server.pem'), FAKE_PRIVATE);
  fs.writeFileSync(path.join(keys, 'public.pem'), FAKE_CERT);
  fs.writeFileSync(path.join(keys, 'README.md'), 'fake keys for tests\n');
  fs.writeFileSync(path.join(home, '.aws', 'credentials'), '[default]\naws_access_key_id = AKIAEXAMPLEFAKEKEY00\n');
  fs.writeFileSync(path.join(proj, 'docs', 'notes-1.txt'), 'hello\n');
  fs.writeFileSync(path.join(proj, 'docs', 'notes-2.txt'), 'world\n');
  return { home, proj, keys, opts: { home, cwd: proj, env: { HOME: home } } };
}

test('a pattern read after a cd is refused when it matches a private key there, as it is without the cd', (t) => {
  const { home, opts } = layout(t);
  const direct = 'cat ' + path.join(home, 'keys', 'server.*');
  assert.ok(policy.bashDenial(direct, opts), direct);
  for (const cmd of ['cd ~/keys && cat server.*', 'cd ~/keys; cat server.*', 'cd ~/keys && cat ./server.*', 'cd ~/keys && cat serve?.pem',
    'cd ~/keys && cat [s]erver.pem', 'cd ~/keys && cat ser[a-z]er.*', 'cd ~/keys && cat {server,public}.pem', 'pushd ~/keys && cat server.*',
    'cd ~ && cat keys/server.*', 'cd ~/keys && cp server.* out.pem']) {
    const d = policy.bashDenial(cmd, opts);
    assert.ok(d, cmd);
    // The refusal names the pattern as typed, not the pattern joined to the folder it was expanded in.
    assert.ok(!d.includes(path.join(home, 'keys', 's')), cmd);
  }
});

test('a pattern read after a cd that reaches a private key through a link is refused', (t) => {
  const { keys, opts } = layout(t);
  // Windows needs Developer Mode or an elevated shell to make links: skip only there, and only for that error.
  try {
    fs.symlinkSync(path.join(keys, 'server.pem'), path.join(keys, 'privlink'), 'file');
    fs.symlinkSync(path.join(keys, 'public.pem'), path.join(keys, 'publink'), 'file');
  } catch (e) {
    if (process.platform !== 'win32' || e.code !== 'EPERM') throw e;
    t.skip('making a symbolic link needs Developer Mode or an elevated shell on Windows (EPERM)'); return;
  }
  assert.ok(policy.bashDenial('cat ~/keys/priv*', opts), 'cat ~/keys/priv*');
  for (const cmd of ['cd ~/keys && cat priv*', 'cd ~/keys; cat priv*', 'cd ~/keys && cat ./priv*', 'cd ~/keys && cat privlin?',
    'cd ~/keys && cat [p]rivlink', 'cd ~/keys && cat pr[!x]vlink', 'cd ~/keys && cat priv* && cat README.md']) {
    assert.ok(policy.bashDenial(cmd, opts), cmd);
  }
  // A link to a certificate holds no private key.
  for (const cmd of ['cd ~/keys && cat pub*', 'cd ~/keys && cat publ?nk', 'cd ~/keys && cat [p]ublink']) {
    assert.equal(policy.bashDenial(cmd, opts), null, cmd);
  }
});

test('a pattern read after a cd into a credential folder is refused', (t) => {
  const { opts } = layout(t);
  assert.ok(policy.bashDenial('cat ~/.aws/cred*', opts), 'cat ~/.aws/cred*');
  for (const cmd of ['cd ~/.aws && cat cred*', 'cd ~/.aws; cat c?edentials', 'cd ~/.aws && cat ./[c]redentials', 'cd ~ && cat .aws/cred*',
    // A cd zn cannot follow may lead into a credential folder of the home folder, as for a plain name (cd $X && cat credentials).
    'cd $X && cat cred*', 'cd "$X" && cat credential?']) {
    assert.ok(policy.bashDenial(cmd, opts), cmd);
  }
});

test('a pattern after a cd that matches only certificates or ordinary files is allowed', (t) => {
  const { opts } = layout(t);
  for (const cmd of ['cd ~/keys && cat pub*', 'cd ~/keys && cat publi?.pem', 'cd ~/keys && cat READ*', 'cd docs && cat notes-*',
    'cd docs && cat notes-?.txt', 'cd docs && cat notes-[12].txt', 'cd $X && cat notes-*', 'cd ~/keys && ls server.*']) {
    assert.equal(policy.bashDenial(cmd, opts), null, cmd);
  }
});

test('a pattern after a cd that is too broad to check is refused, as it is without the cd', (t) => {
  const { home, opts } = layout(t);
  const big = path.join(home, 'big');
  fs.mkdirSync(big);
  for (let i = 0; i < 5100; i++) fs.writeFileSync(path.join(big, 'f' + i + '.txt'), '');
  assert.ok(policy.bashDenial('cat ' + path.join(home, 'big', 'f*', 'x*'), opts), 'direct');
  assert.ok(policy.bashDenial('cd ~/big && cat f*/x*', opts), 'cd ~/big && cat f*/x*');
});
