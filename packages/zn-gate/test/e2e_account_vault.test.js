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

const HARNESS = path.resolve(__dirname, '..', '..', '..', 'bench', 'e2e', 'harness');
const HELPER = path.join(HARNESS, 'account_vault.sh');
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

test('every script that starts the test vault opens and closes the one of the account', { skip: fs.existsSync(HARNESS) ? false : 'not in this package: bench/ is only in the repository' }, () => {
  const seen = [];
  for (const f of fs.readdirSync(HARNESS).filter((n) => /\.(sh|ps1)$/.test(n))) {
    const lines = fs.readFileSync(path.join(HARNESS, f), 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l));
    const at = (re) => lines.findIndex((l) => re.test(l));
    const start = at(/vault_daemon\.js/);
    if (start < 0) continue;
    seen.push(f);
    const [open, close] = f.endsWith('.ps1') ? [/Open-AccountVault/, /^\s*Close-AccountVault/] : [/^\s*account_vault_open\b/, /trap .*account_vault_close.* EXIT/];
    assert.ok(at(open) >= 0 && at(open) < start, f + ' opens the vault of the account before it starts the daemon');
    assert.ok(at(close) > at(open), f + ' closes it at the end');
    for (const l of lines) assert.ok(!/ZN_HOME\s*=/.test(l) || /Open-AccountVault/.test(l), f + ' names another vault: ' + l.trim());
  }
  assert.ok(seen.length >= 7, 'the scripts were found: ' + seen.join(', '));
});

if (process.platform === 'win32' && fs.existsSync(HARNESS)) {
  const ps = (zn, body) => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-acct-bin-'));
    fs.writeFileSync(path.join(bin, 'node.cmd'), '@echo off\r\necho %FAKE_ACCOUNT_ZN%\r\n');
    try {
      return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `. '${path.join(HARNESS, 'e2e_common.ps1').replace(/'/g, "''")}'; ${body}`],
        { encoding: 'utf8', env: { ...process.env, PATH: bin + ';' + process.env.PATH, Path: undefined, FAKE_ACCOUNT_ZN: zn } });
    } finally { fs.rmSync(bin, { recursive: true, force: true }); }
  };

  test('Windows: the run makes the vault folder of the account and deletes it; one that is there is refused', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-acct-'));
    try {
      const zn = path.join(home, '.zn');
      const r = ps(zn, "$d = Open-AccountVault; 'zn=' + $d; Set-Content (Join-Path $d 'state') x; 'there=' + (Test-Path $d); Close-AccountVault; Close-AccountVault; 'after=' + (Test-Path $d)");
      assert.strictEqual(r.status, 0, r.stderr);
      assert.deepStrictEqual(r.stdout.trim().split(/\r?\n/), ['zn=' + zn, 'there=True', 'after=False']);

      fs.mkdirSync(zn); fs.writeFileSync(path.join(zn, 'vault.age'), 'the vault of a person');
      const no = ps(zn, "try { Open-AccountVault; 'reached' } finally { Close-AccountVault }");
      assert.notStrictEqual(no.status, 0);
      assert.ok(!no.stdout.includes('reached'), no.stdout);
      assert.match(no.stderr.replace(/\s+/g, ' '), /already there/);
      assert.strictEqual(fs.readFileSync(path.join(zn, 'vault.age'), 'utf8'), 'the vault of a person');
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });

  test('Windows: an account without a home folder is refused', () => {
    for (const bad of ['undefined', 'C:\\.zn', '\\\\server\\home\\.zn']) {
      const r = ps(bad, "Open-AccountVault; 'reached'");
      assert.notStrictEqual(r.status, 0, bad);
      assert.ok(!r.stdout.includes('reached'), r.stdout);
    }
  });
}
