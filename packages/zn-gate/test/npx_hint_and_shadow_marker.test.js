'use strict';
// Two quick-start fixes:
//  - a hint that names a follow-up command uses the way the person started zn: through npx there is no `zn` in
//    their shell, even though npx puts a temporary `zn` on PATH while the tool runs;
//  - the marker `zn env shadow` writes into a database URL is not a secret, a real password still is.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tempDir } = require('./helpers/tmp');
const { znCommand, znOnPath, PACKAGE_VERSION } = require('../lib/zn-command');
const { redactSecrets } = require('../lib/rules');

const posix = process.platform !== 'win32';
const CLI = path.join(__dirname, '..', 'bin', 'cli.js');

function fakeZn(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'zn');
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return file;
}

test('znCommand: the temporary bin folder of npx does not count as zn being installed', { skip: !posix && 'POSIX paths' }, (t) => {
  const root = tempDir(t, 'zn-npx-');
  const npxBin = path.join(root, '.npm', '_npx', 'abc123', 'node_modules', '.bin');
  fakeZn(npxBin);
  assert.equal(znOnPath({ PATH: npxBin }), false);
  assert.equal(znCommand('unlock', { env: { PATH: npxBin } }), 'npx -y zn-gate@' + PACKAGE_VERSION + ' unlock');
  // The same with a real install next to it: the real one wins.
  const real = path.join(root, 'usr', 'bin');
  fakeZn(real);
  assert.equal(znCommand('unlock', { env: { PATH: npxBin + path.delimiter + real } }), 'zn unlock');
});

test('znCommand: pnpm dlx and bunx folders do not count either', { skip: !posix && 'POSIX paths' }, (t) => {
  const root = tempDir(t, 'zn-dlx-');
  for (const sub of ['dlx-1234', 'bunx-1000-zn-gate']) {
    const bin = path.join(root, sub, 'node_modules', '.bin');
    fakeZn(bin);
    assert.equal(znOnPath({ PATH: bin }), false, sub);
  }
});

test('znCommand: under npm exec the node_modules/.bin folders of the project do not count', { skip: !posix && 'POSIX paths' }, (t) => {
  const root = tempDir(t, 'zn-exec-');
  const local = path.join(root, 'project', 'node_modules', '.bin');
  fakeZn(local);
  assert.equal(znOnPath({ PATH: local, npm_command: 'exec' }), false);
  // Outside npm exec the folder is whatever the person put on their PATH.
  assert.equal(znOnPath({ PATH: local }), true);
});

test('the locked-vault message, as run through npx, names the npx command and not zn', { skip: !posix && 'POSIX paths' }, (t) => {
  const root = tempDir(t, 'zn-locked-');
  const npxBin = path.join(root, 'cache', '_npx', 'abc123', 'node_modules', '.bin');
  fakeZn(npxBin);
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const code = "const { humanError, messageWithUnlockHint, CODES } = require(process.argv[1]);" +
    "const e = Object.assign(new Error('vault is locked'), { code: CODES.LOCKED, vaultNotRunning: true });" +
    "console.log(humanError(e)); console.log(messageWithUnlockHint(Object.assign(new Error('vault is locked'), { code: CODES.LOCKED })));";
  const env = { PATH: npxBin + path.delimiter + process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: root, npm_command: 'exec' };
  const r = spawnSync(process.execPath, ['-e', code, path.join(__dirname, '..', 'lib', 'errors.js')], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.match(/npx -y zn-gate@\S+ unlock/g).length, 2, r.stdout);
  assert.doesNotMatch(r.stdout, /(^|[^\w@-])zn unlock/m, r.stdout);
  // A person who has zn installed for real keeps the short form.
  const real = path.join(root, 'usr', 'bin');
  fakeZn(real);
  const env2 = { ...env, PATH: npxBin + path.delimiter + real + path.delimiter + process.env.PATH };
  const r2 = spawnSync(process.execPath, ['-e', code, path.join(__dirname, '..', 'lib', 'errors.js')], { env: env2, encoding: 'utf8' });
  assert.match(r2.stdout, /with: zn unlock\./, r2.stdout);
});

test('a database URL that holds the shadow marker is clean, a real password is still found', () => {
  for (const t of [
    'DATABASE_URL=postgres://user:__ZN_DATABASE_URL_PASSWORD__@db.example.com/app',
    'postgres://app:__ZN_DB_PASSWORD__@db.example.com/app',
    'mysql://app:__ZN_DB2_PASSWORD_1__@db.example.com',
    'redis://app:__ZN_R_PASSWORD__@cache.example.com',
  ]) {
    assert.equal(redactSecrets(t).sanitized, t, t);
  }
  const fake = 'ZnTestFakePw42x';
  for (const t of [
    'postgres://app:' + fake + '@db.example.com/app',
    // Only the exact marker is exempt: anything around it, or a different spelling, is still a password.
    'postgres://app:__ZN_DB_PASSWORD__' + fake + '@db.example.com/app',
    'postgres://app:' + fake + '__ZN_DB_PASSWORD__@db.example.com/app',
    'postgres://app:__zn_db_password__@db.example.com/app',
    'postgres://app:__ZN_db_password__@db.example.com/app',
    'postgres://app:__ZN___PASSWORD@db.example.com/app',
    'postgres://app:__ZN_DB-PASSWORD__@db.example.com/app',
    'postgres://app:__ZN_DB_PASSWORD_@db.example.com/app',
    'postgres://app:_ZN_DB_PASSWORD__@db.example.com/app',
    'postgres://app:__ZN_DB_PASSWORD__:' + fake + '@db.example.com/app',
  ]) {
    assert.match(redactSecrets(t).sanitized, /\[REDACTED_DB_PASSWORD\]/, t);
  }
});

test('scan reports a shadowed .env as clean', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'zn-shadow-scan-'));
  try {
    fs.writeFileSync(path.join(dir, '.env'), 'DATABASE_URL=postgres://user:__ZN_DATABASE_URL_PASSWORD__@db.example.com/app\nAWS_ACCESS_KEY_ID=__ZN_AWS_ACCESS_KEY_ID__\n');
    const r = spawnSync(process.execPath, [CLI, 'scan', dir], { encoding: 'utf8', env: { ...process.env, ZN_LOCAL_ONLY: 'true' } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    fs.writeFileSync(path.join(dir, '.env'), 'DATABASE_URL=postgres://user:ZnTestFakePw42x@db.example.com/app\n');
    const bad = spawnSync(process.execPath, [CLI, 'scan', dir], { encoding: 'utf8', env: { ...process.env, ZN_LOCAL_ONLY: 'true' } });
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    assert.ok(!bad.stdout.includes('ZnTestFakePw42x'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('on Windows the printed hints say npx, not npx.cmd', () => {
  const { cliName, winCommandText, winManualText } = require('../lib/zn-command');
  assert.equal(cliName('npx', 'win32'), 'npx');
  assert.equal(znCommand('env shadow .env', { platform: 'win32', env: { PATH: '' } }), 'npx -y zn-gate@' + PACKAGE_VERSION + ' env shadow .env');
  assert.equal(winCommandText('Run `npx -y zn-gate init`', 'win32'), 'Run `npx -y zn-gate init`');
  assert.equal(winManualText('npx -y zn-gate env shadow .env', 'win32'), 'npx -y zn-gate env shadow .env');
  // The scan hint in the CLI, built for the Windows platform.
  const prev = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    const hint = spawnSync(process.execPath, ['-e',
      "Object.defineProperty(process,'platform',{value:'win32'});const {cliName}=require(process.argv[1]);console.log(cliName('npx')+' -y zn-gate env shadow .env')",
      path.join(__dirname, '..', 'lib', 'zn-command.js')], { encoding: 'utf8' });
    assert.equal(hint.stdout.trim(), 'npx -y zn-gate env shadow .env');
  } finally {
    Object.defineProperty(process, 'platform', prev);
  }
});
