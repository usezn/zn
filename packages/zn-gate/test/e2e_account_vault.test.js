'use strict';
/**
 * bench/e2e/harness/account_vault.sh: the test vault of an end-to-end run is the one of the account. A folder that is
 * already there is refused and left as it was; the folder the run made is deleted. A stub `node` names a temporary home.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HELPER = path.resolve(__dirname, '..', '..', '..', 'bench', 'e2e', 'harness', 'account_vault.sh');
const skip = process.platform === 'win32' ? 'POSIX only: a bash helper' : fs.existsSync(HELPER) ? false : 'not in this package: bench/ is only in the repository';

function run(home, body) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-acct-bin-'));
  fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\nprintf "%s\\n" "$FAKE_ACCOUNT_ZN"\n', { mode: 0o755 });
  try {
    return spawnSync('bash', ['-c', 'set -euo pipefail; . "$1"; ' + body, 'bash', HELPER],
      { encoding: 'utf8', env: { PATH: bin + ':/usr/bin:/bin', FAKE_ACCOUNT_ZN: home, HOME: '/nonexistent', ZN_HOME: '/nonexistent/zn' } });
  } finally { fs.rmSync(bin, { recursive: true, force: true }); }
}

test('the run makes the vault folder of the account, exports it, and deletes it at the end', { skip }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-acct-'));
  try {
    const zn = path.join(home, '.zn');
    const r = run(zn, 'account_vault_open; echo "zn=$ZN_HOME"; stat -c %a "$ZN_HOME" 2>/dev/null || stat -f %Lp "$ZN_HOME"; echo x > "$ZN_HOME/state"; account_vault_close; account_vault_close');
    assert.strictEqual(r.status, 0, r.stderr);
    const [named, mode] = r.stdout.trim().split('\n');
    assert.strictEqual(named, 'zn=' + zn);
    assert.match(mode, /^2?700$/, 'only the account can open it (2: a group mark inherited from the temporary folder)');
    assert.strictEqual(fs.existsSync(zn), false);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('an account that already has a .zn folder is refused, and nothing in it changes', { skip }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-acct-'));
  try {
    const zn = path.join(home, '.zn');
    fs.mkdirSync(zn); fs.writeFileSync(path.join(zn, 'vault.age'), 'the vault of a person');
    const r = run(zn, 'trap account_vault_close EXIT; account_vault_open; echo reached');
    assert.notStrictEqual(r.status, 0);
    assert.ok(!r.stdout.includes('reached'), r.stdout);
    assert.match(r.stderr, /already there/);
    assert.strictEqual(fs.readFileSync(path.join(zn, 'vault.age'), 'utf8'), 'the vault of a person');
    assert.deepStrictEqual(fs.readdirSync(zn), ['vault.age']);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('an account without a home folder is refused', { skip }, () => {
  for (const bad of ['', '/.zn', 'undefined/.zn']) {
    const r = run(bad, 'account_vault_open; echo reached');
    assert.notStrictEqual(r.status, 0, JSON.stringify(bad));
    assert.ok(!r.stdout.includes('reached'), r.stdout);
  }
});
