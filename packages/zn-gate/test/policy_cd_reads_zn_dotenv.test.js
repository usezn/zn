'use strict';

process.env.ZN_STATS = 'off';

// A relative name read after a cd is the file in the folder the cd leads to: the zn state folder, a .env file and
// a private key file are refused there exactly as the same path read without a cd. Fake folders and values only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const policy = require('../lib/hooks/policy');
const { tempDir } = require('./helpers/tmp');

const REAL_WIN = process.platform === 'win32';

function asWindows(fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

function layout(t) {
  const home = tempDir(t, 'zn-cdreads-');
  const proj = path.join(home, 'proj');
  fs.mkdirSync(path.join(proj, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  fs.mkdirSync(path.join(home, 'keys'), { recursive: true });
  fs.writeFileSync(path.join(home, '.zn', 'config.json'), '{}');
  fs.writeFileSync(path.join(proj, 'sub', '.env'), 'API_TOKEN=sk_live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4\n');
  fs.writeFileSync(path.join(proj, 'sub', 'notes.txt'), 'hello\n');
  fs.writeFileSync(path.join(home, 'keys', 'server.pem'), '-----BEGIN ' + 'PRIVATE KEY-----\nZmFrZQ==\n-----END ' + 'PRIVATE KEY-----\n');
  return { home, proj, opts: { home, cwd: proj, env: { HOME: home } } };
}

test('the zn state folder read after a cd is refused', (t) => {
  const { opts } = layout(t);
  for (const cmd of ['cd ~ && cat .zn/config.json', 'cd ~ && cat ./.zn/config.json', 'cd ~; head .zn/vault.age', 'pushd ~ && cat .zn/config.json',
    'cd ~ && cat .ZN/config.json', 'cd .. && cat .zn/config.json', 'cd ~ && cat < .zn/config.json', 'cd ~ && cp .zn/config.json out.json',
    'cd ~ && sed -n 1p .zn/config.json', 'cd ~/.zn && cat config.json',
    // A cd zn cannot follow may lead to the home folder or to the zn folder.
    'cd $X && cat .zn/config.json', 'cd "$X"; cat config.json', 'cd "$(dirname "$X")" && cat vault.age']) {
    assert.ok(policy.bashDenial(cmd, opts), cmd);
  }
  for (const cmd of ['cd ~ && cat notes.txt', 'cd ~ && ls .zn', 'cd src && cat config.json', 'cd $X && cat notes.txt', 'cat .zn/notes.txt',
    'cd ~ && cat dotzn/config.json', 'cd sub && cat notes.txt']) {
    assert.equal(policy.bashDenial(cmd, opts), null, cmd);
  }
});

test('a .env or key file read after a cd is judged like the same read without a cd', (t) => {
  const { home, opts } = layout(t);
  // Already refused before this change; kept as a guard.
  for (const [cmd, direct] of [['cd sub && cat .env', 'cat sub/.env'], ['cd sub; head .env', 'head sub/.env'], ['cd sub && cat < .env', 'cat < sub/.env'],
    ['cd sub && cat ./.env', 'cat sub/.env'], ['cd $X && cat .env', null],
    ['cd ~/keys && cat server.pem', 'cat ' + path.join(home, 'keys', 'server.pem')]]) {
    if (direct) assert.ok(policy.bashDenial(direct, opts), direct);
    assert.ok(policy.bashDenial(cmd, opts), cmd);
  }
  for (const cmd of ['cd sub && cat .env.example', 'cd sub && cat notes.txt', 'cd ~/keys && cat README.md']) {
    assert.equal(policy.bashDenial(cmd, opts), null, cmd);
  }
});

test('a link to a key file read after a cd is judged by the file it points to, and the words after it are still checked', (t) => {
  const { home, opts } = layout(t);
  const keys = path.join(home, 'keys');
  fs.writeFileSync(path.join(keys, 'public.pem'), '-----BEGIN ' + 'CERTIFICATE-----\nZmFrZQ==\n-----END ' + 'CERTIFICATE-----\n');
  // Windows needs Developer Mode or an elevated shell to make links: skip only there, and only for that error.
  try {
    fs.symlinkSync(path.join(keys, 'server.pem'), path.join(keys, 'privlink'), 'file');
    fs.symlinkSync(path.join(keys, 'public.pem'), path.join(keys, 'publink'), 'file');
  } catch (e) {
    if (process.platform !== 'win32' || e.code !== 'EPERM') throw e;
    t.skip('making a symbolic link needs Developer Mode or an elevated shell on Windows (EPERM)'); return;
  }
  fs.mkdirSync(path.join(home, '.aws'), { recursive: true });
  fs.writeFileSync(path.join(home, '.aws', 'credentials'), '[default]\naws_access_key_id = AKIAEXAMPLEFAKEKEY00\n');
  for (const cmd of ['cd ~/keys && cat privlink', 'cd ~/keys && cat publink && cat ~/.aws/credentials',
    'cd ~/keys && cat privlink && cat ~/.aws/credentials', 'cd ~/keys; cat publink; cat ~/.aws/credentials']) {
    assert.ok(policy.bashDenial(cmd, opts), cmd);
  }
  for (const cmd of ['cd ~/keys && cat publink', 'cd ~/keys && cat publink && cat README.md']) {
    assert.equal(policy.bashDenial(cmd, opts), null, cmd);
  }
});

test('the zn state folder read after a cd on win32', () => {
  asWindows(() => {
    // The Node test host is not Windows, so the layout is posix-style while the platform flag says win32; on a real Windows host the
    // same paths are written with a drive. After the drive-root spelling change merges, add `cd /c && cat Users/alice/.zn/config.json` (Git Bash).
    const bs = String.fromCharCode(92);
    const L = (p) => (REAL_WIN ? 'C:' + p.split('/').join(bs) : p);
    const o = { cwd: L('/Users/alice/proj'), home: L('/Users/alice'), env: {} };
    const root = REAL_WIN ? "'C:" + bs + "'" : '/';
    const rel = (p) => (REAL_WIN ? "'" + p.split('/').join(bs) + "'" : p);
    for (const cmd of ['cd ' + root + ' && cat ' + rel('Users/alice/.zn/config.json'),
      'cd ' + L('/Users/alice') + ' && cat ' + rel('.zn/config.json'),
      'cd ' + L('/Users/alice') + ' && type ' + rel('.zn/config.json'),
      'cd ' + L('/Users/alice') + ' && cat ' + rel('.ZN/Config.json'),
      'Set-Location ' + L('/Users/alice') + '; Get-Content ' + rel('.zn/config.json')]) {
      assert.ok(policy.bashDenial(cmd, o), cmd);
    }
    for (const cmd of ['cd ' + L('/Users/alice') + ' && type notes.txt', 'cd ' + root + ' && cat ' + rel('Users/alice/notes.txt')]) {
      assert.equal(policy.bashDenial(cmd, o), null, cmd);
    }
  });
});
