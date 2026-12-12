'use strict';

process.env.ZN_STATS = 'off';

// `evidence --export` to standard output: a full disk gives one plain line and exit 1; a closed pipe
// (for example | head) ends quietly with 141 and no stack trace. An export works from a read-only zn
// folder, and a pack that cannot make its private copy says it is the copy, not the log, that failed.
// The same wording as the Python package. One difference: from a read-only zn folder npm still exports
// (one read of the log through a single open file), while Python, which works on a private copy, stops with exit 1.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const ev = require('../lib/evidence');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const posixUser = process.platform !== 'win32' && !(process.getuid && process.getuid() === 0);

function ledger(t, n) {
  const home = tempDir(t, 'zn-export-werr-');
  const znHome = path.join(home, '.zn');
  fs.mkdirSync(znHome, { recursive: true });
  const file = path.join(znHome, 'evidence.jsonl');
  for (let i = 0; i < n; i++) {
    assert.ok(ev.logEvidence({ phase: 'tool-call', tool_name: `example_tool_${i}`, payload: `payload ${i}`, verdict: 'allow', engine: 'test' }, file, { noStats: true }));
  }
  return { home, znHome };
}

function env(l) {
  return { ...process.env, HOME: l.home, USERPROFILE: l.home, ZN_HOME: l.znHome, ZN_STATS: 'off' };
}

test('a read-only zn folder still exports', { skip: !posixUser && 'needs a non-root POSIX user' }, (t) => {
  const l = ledger(t, 3);
  fs.chmodSync(l.znHome, 0o500);
  let r;
  let left;
  try {
    r = spawnSync(process.execPath, [CLI, 'evidence', '--export'], { env: env(l), encoding: 'utf8' });
    left = fs.readdirSync(l.znHome);
  } finally {
    fs.chmodSync(l.znHome, 0o700);
  }
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /example_tool_2/);
  assert.deepEqual(left, ['evidence.jsonl']);
});

test('a pack from a read-only zn folder says the private copy cannot be made, not that the log cannot be read', { skip: !posixUser && 'needs a non-root POSIX user' }, (t) => {
  const l = ledger(t, 3);
  const out = path.join(l.home, 'pack');
  fs.chmodSync(l.znHome, 0o500);
  let r;
  try {
    r = spawnSync(process.execPath, [CLI, 'evidence', 'pack', '--out', out], { env: env(l), encoding: 'utf8' });
  } finally {
    fs.chmodSync(l.znHome, 0o700);
  }
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /Cannot make a private copy of the evidence log: /);
  assert.doesNotMatch(r.stderr, /Cannot read the evidence log/);
  assert.equal(fs.existsSync(out), false);
});

test('a full disk on standard output prints one plain line and exits 1', { skip: !fs.existsSync('/dev/full') && 'needs /dev/full' }, (t) => {
  const l = ledger(t, 3);
  const fd = fs.openSync('/dev/full', 'w');
  t.after(() => fs.closeSync(fd));
  const r = spawnSync(process.execPath, [CLI, 'evidence', '--export'], { env: env(l), encoding: 'utf8', stdio: ['ignore', fd, 'pipe'] });
  assert.equal(r.status, 1, r.stderr);
  const lines = r.stderr.split('\n').filter((x) => x.trim());
  assert.equal(lines.length, 1, r.stderr);
  assert.ok(lines[0].startsWith('zn-gate: the export was not saved. The disk that holds the output is full.'), lines[0]);
  assert.doesNotMatch(r.stderr, /\n\s+at |node:internal|Error:/);
});

test('a closed pipe ends quietly with 141', { skip: (process.platform === 'win32' || spawnSync('bash', ['-c', 'true']).status !== 0) && 'needs bash' }, (t) => {
  const l = ledger(t, 1500);
  const script = '"$NODE" "$CLI" evidence --export | head -c 1 > /dev/null; echo "rc=${PIPESTATUS[0]}"';
  const r = spawnSync('bash', ['-c', script], { env: { ...env(l), NODE: process.execPath, CLI }, encoding: 'utf8' });
  assert.match(r.stdout, /rc=141/, r.stdout + r.stderr);
  assert.equal(r.stderr, '');
});

test('a stdout error after the export is not swallowed (the export-only handler is reset)', { skip: process.platform === 'win32' && 'needs posix paths' }, (t) => {
  const l = ledger(t, 3);
  const pre = path.join(l.home, 'late-stdout-error.js');
  fs.writeFileSync(pre, "process.on('beforeExit', () => { const e = new Error('late stdout failure'); e.code = 'EIO'; process.stdout.emit('error', e); });\n");
  const r = spawnSync(process.execPath, ['-r', pre, CLI, 'evidence', '--export'], { env: env(l), encoding: 'utf8' });
  assert.match(r.stdout, /example_tool_2/);
  assert.notEqual(r.status, 0, 'the late error must not be swallowed');
  assert.match(r.stderr, /late stdout failure/);
});
