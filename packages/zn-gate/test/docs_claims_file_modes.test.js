'use strict';
// Documented file and folder permissions, pinned (docs/cli.md "evidence pack", docs/threat-model.md "Windows permissions are
// explicit"). POSIX modes are checked on real packs made by the CLI under several umasks; the Windows access-list arguments are
// checked with a stubbed command runner, so these tests run on every system. Temporary folders and invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const winacl = require('../lib/vault/winacl');

const POSIX = process.platform !== 'win32';
const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const ME = 'S-1-5-21-111-222-333-1001';
const SYSTEM = 'S-1-5-18';
const ADMINS = 'S-1-5-32-544';
const NL = String.fromCharCode(10);

function ledger(file) {
  let prev = '0'.repeat(64);
  const lines = [];
  for (let i = 0; i < 2; i += 1) {
    const base = { id: `ev_modes_${i}`, timestamp: `2026-11-0${i + 1}T10:00:00.000Z`, agent_environment: 'agent-a', phase: 'tool-call', tool_name: 'shell', payload_sha256: '0'.repeat(64), payload_preview: 'preview ' + i, verdict: 'allow', rule: null, reason: null, confidence: 1, latency_us: 3, engine: 'e', prev_hash: prev };
    const hash = crypto.createHash('sha256').update(prev + ':' + JSON.stringify(base)).digest('hex');
    lines.push(JSON.stringify({ ...base, record_hash: hash }));
    prev = hash;
  }
  fs.writeFileSync(file, lines.join(NL) + NL);
}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-modes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  ledger(path.join(home, 'evidence.jsonl'));
  return { dir, home };
}

// Runs the real CLI under a given umask (the shell sets it, the packer inherits it).
function packWithUmask(home, umask, out, extra) {
  const args = ['evidence', 'pack', '--out', out].concat(extra || []);
  return spawnSync('sh', ['-c', 'umask "$1"; shift; exec "$@"', 'sh', umask, process.execPath, CLI].concat(args), {
    env: { ...process.env, ZN_HOME: home }, encoding: 'utf8', timeout: 60000,
  });
}
const mode = (p) => fs.statSync(p).mode & 0o777;

for (const umask of ['022', '0', '077']) {
  test(`evidence pack: the folder is 0700 and every file 0600 whatever the umask (umask ${umask}, --include-preview)`, { skip: !POSIX }, (t) => {
    const s = setup(t);
    const out = path.join(s.dir, 'pack');
    const r = packWithUmask(s.home, umask, out, ['--include-preview']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(mode(out), 0o700);
    const names = fs.readdirSync(out);
    assert.ok(names.length >= 3, 'the pack has its files');
    for (const f of names) {
      assert.equal(fs.lstatSync(path.join(out, f)).isFile(), true, f);
      assert.equal(mode(path.join(out, f)), 0o600, f);
    }
  });
}

test('evidence pack: a pack into an existing 0755 folder closes the folder to 0700; every file is 0600', { skip: !POSIX }, (t) => {
  const s = setup(t);
  const out = path.join(s.dir, 'pack');
  fs.mkdirSync(out, { mode: 0o755 });
  fs.chmodSync(out, 0o755);
  const r = packWithUmask(s.home, '022', out);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(mode(out), 0o700);
  for (const f of fs.readdirSync(out)) assert.equal(mode(path.join(out, f)), 0o600, f);
});

test('evidence pack: the private copy folder (tmp next to evidence.jsonl) is 0700 even if it already existed as 0755, and the copy is removed', { skip: !POSIX }, (t) => {
  const s = setup(t);
  const work = path.join(s.home, 'tmp');
  fs.mkdirSync(work, { mode: 0o755 });
  fs.chmodSync(work, 0o755);
  const r = packWithUmask(s.home, '022', path.join(s.dir, 'pack'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(mode(work), 0o700);
  assert.deepEqual(fs.readdirSync(work), [], 'the copy is removed at the end');
});

test('evidence pack: it never writes over an existing file, so a file already there keeps its own mode and the pack stops', { skip: !POSIX }, (t) => {
  const s = setup(t);
  const out = path.join(s.dir, 'pack');
  assert.equal(packWithUmask(s.home, '022', out).status, 0);
  const first = fs.readdirSync(out)[0];
  fs.chmodSync(path.join(out, first), 0o644);
  const again = packWithUmask(s.home, '022', out);
  assert.notEqual(again.status, 0);
  assert.equal(mode(path.join(out, first)), 0o644, 'the old file was left as it was');
});

// ---- Windows (docs/threat-model.md "Windows permissions are explicit"): arguments only, on every system ----

const OPEN_DIR = 'O:' + ME + 'G:S-1-5-21-111-222-333-513D:AI(A;OICIID;FA;;;' + ME + ')(A;OICIID;0x1200a9;;;BU)(A;OICIID;FA;;;SY)';
const GOOD_DIR = 'O:' + ME + 'D:PAI(A;OICI;FA;;;' + ME + ')';
const GOOD_FILE = 'O:' + ME + 'D:P(A;;FA;;;' + ME + ')';

function applied(isDir) {
  const calls = [];
  let sddl = isDir ? OPEN_DIR : 'O:' + ME + 'D:AI(A;ID;0x1200a9;;;BU)(A;ID;FA;;;' + ME + ')';
  const tools = {
    powershell: 'powershell',
    run(file, args, env) {
      const script = args[args.length - 1];
      const kind = script.includes('WindowsIdentity') ? 'sid' : script.includes('SetAccessRuleProtection') ? 'set' : 'read';
      calls.push({ kind, script, env });
      if (kind === 'sid') return { status: 0, stdout: ME };
      if (kind === 'set') { sddl = isDir ? GOOD_DIR : GOOD_FILE; return { status: 0, stdout: '' }; }
      return { status: 0, stdout: sddl };
    },
  };
  winacl.ensurePrivate(isDir ? 'C:\\zn\\vault' : 'C:\\zn\\run\\session.key', { dir: isDir, tools });
  return calls.find((c) => c.kind === 'set');
}

for (const isDir of [true, false]) {
  test(`windows ACL: what is set on a ${isDir ? 'folder' : 'file'} is protected, has one allow entry for the account, and never names SYSTEM or Administrators`, () => {
    const set = applied(isDir);
    assert.ok(set, 'the list was replaced');
    assert.equal(set.env.ZN_ACL_SID, ME);
    const text = set.script;
    assert.ok(text.includes('SetAccessRuleProtection($true, $false)'), 'inheritance off, parent entries not copied');
    assert.equal(text.match(/\.AddAccessRule\(/g).length, 2, 'one entry per branch (folder or file), none more');
    assert.ok(!/NT AUTHORITY|Administrators|WellKnownSidType|BuiltinAdministrators|LocalSystemSid/.test(text));
    assert.ok(!text.includes(SYSTEM) && !text.includes(ADMINS));
    assert.ok(!/;SY\)|;BA\)/.test(text));
    assert.ok(!text.includes('S-1-5-21'), 'the SID travels in the environment only');
  });
}

test('windows ACL: the folder entry is inherited by files and subfolders; the file entry carries no inheritance flags', () => {
  const dirScript = applied(true).script;
  assert.ok(dirScript.includes('[int]1 -bor [int]2'));
  const fileScript = applied(false).script;
  assert.ok(fileScript.includes('FileSecurity') && fileScript.includes('[System.IO.FileInfo]::new($p).SetAccessControl'));
});

test('windows ACL: the read-back accepts the account, SYSTEM and Administrators and refuses anyone else or another owner', () => {
  assert.deepEqual(winacl.problems('O:' + ME + 'D:P(A;;FA;;;' + ME + ')(A;;FA;;;SY)(A;;FA;;;BA)', ME, {}), []);
  assert.ok(winacl.problems('O:' + ME + 'D:P(A;;FA;;;' + ME + ')(A;;0x1200a9;;;BU)', ME, {}).length > 0);
  assert.ok(winacl.problems('O:' + ME + 'D:P(A;;FA;;;' + ME + ')(A;;FA;;;WD)', ME, {}).length > 0);
  assert.ok(winacl.problems('O:S-1-5-21-111-222-333-1002D:P(A;;FA;;;' + ME + ')', ME, {}).length > 0, 'another owner');
});

test('windows ACL: the pack folder and its private copy folder go through the same owner-only list, set and read back', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'evidence_pack.js'), 'utf8');
  assert.ok(/winacl'\)\.ensurePrivate\(dir, \{ dir: true \}\)/.test(src));
  assert.ok(/winacl'\)\.ensurePrivate\(base, \{ dir: true \}\)/.test(src));
});
