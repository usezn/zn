'use strict';
// evidence pack: a write failure in the middle of the pack. The records file, chain.json and
// manifest.json are each made to fail in turn (the fs write for that one file only, in a child
// process). The pack stops with exit 1 and says the folder is incomplete, and what is left on disk
// is not accepted by `evidence pack --check`. Temporary folders and invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const GENESIS = '0'.repeat(64);

// Preloaded into the child with --require. ZN_TEST_FAIL picks the file whose write fails.
const PRELOAD = `
const fs = require('fs');
const path = require('path');
const which = process.env.ZN_TEST_FAIL;
const fail = () => { const e = new Error('ENOSPC: no space left on device, write'); e.code = 'ENOSPC'; return e; };
const realOpen = fs.openSync;
const realWriteSync = fs.writeSync;
const realWriteFile = fs.writeFileSync;
let recordsFd = null;
let targetFd = null;
let recordsWrites = 0;
fs.openSync = function (p, ...rest) {
  const fd = realOpen.call(fs, p, ...rest);
  if (typeof p === 'string' && p.endsWith('records.jsonl') && !p.includes('evidence.jsonl')) recordsFd = fd;
  if (typeof p === 'string' && path.basename(p) === which + '.json') targetFd = fd;
  return fd;
};
fs.writeSync = function (fd, ...rest) {
  if (which === 'records' && fd === recordsFd && ++recordsWrites === 2) throw fail();
  if (fd === targetFd && fd !== null) {
    // A cut-off write: part of the file is on disk when the error comes.
    const data = rest[0];
    realWriteSync.call(fs, fd, data, 0, Math.floor(data.length / 2));
    throw fail();
  }
  return realWriteSync.call(fs, fd, ...rest);
};
`;

function buildLedger(file, n) {
  let prev = GENESIS;
  const lines = [];
  for (let i = 0; i < n; i++) {
    const base = {
      id: `ev_test_${i}`, timestamp: `2026-11-0${i + 1}T10:00:00.000Z`, agent_environment: 'agent-a', phase: 'tool-call',
      tool_name: 'shell', payload_sha256: '0'.repeat(64), payload_preview: `preview ${i}`, verdict: 'allow', rule: null,
      reason: null, confidence: 1, latency_us: 3, engine: 'e', prev_hash: prev,
    };
    const hash = crypto.createHash('sha256').update(prev + ':' + JSON.stringify(base)).digest('hex');
    lines.push(JSON.stringify({ ...base, record_hash: hash }));
    prev = hash;
  }
  fs.writeFileSync(file, lines.join('\n') + '\n');
}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-incomplete-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  buildLedger(path.join(home, 'evidence.jsonl'), 4);
  const preload = path.join(dir, 'preload.js');
  fs.writeFileSync(preload, PRELOAD);
  return { dir, home, preload, out: path.join(dir, 'pack') };
}

function run(s, args, failFile) {
  const nodeArgs = failFile ? ['--require', s.preload] : [];
  return spawnSync(process.execPath, [...nodeArgs, CLI, 'evidence', ...args], {
    env: { ...process.env, ZN_HOME: s.home, ...(failFile ? { ZN_TEST_FAIL: failFile } : {}) },
    encoding: 'utf8', timeout: 60000,
  });
}

for (const failFile of ['records', 'chain', 'manifest']) {
  test(`a write failure in ${failFile === 'records' ? 'the middle of the records file' : failFile + '.json'}: exit 1, folder named incomplete, pack rejected`, (t) => {
    const s = setup(t);
    const r = run(s, ['pack', '--out', s.out], failFile);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /zn-gate: the pack stopped\. .*ENOSPC.*\. .* is incomplete: do not use it\./);
    assert.equal(r.stderr.includes('was not written'), false);
    assert.equal(r.stdout.includes('Pack written'), false);
    // What is on disk must not pass as a finished pack.
    assert.equal(fs.existsSync(path.join(s.out, 'manifest.json')) && failFile !== 'manifest', false, 'no manifest on a pack that stopped before it');
    // The file whose write failed is removed, not left half written.
    if (failFile !== 'records') assert.equal(fs.existsSync(path.join(s.out, failFile + '.json')), false);
    else assert.equal(fs.existsSync(path.join(s.out, 'records.jsonl')), false);
    const check = run(s, ['pack', '--check', s.out]);
    assert.equal(check.status, 1, 'the half pack is rejected: ' + check.stdout + check.stderr);
    assert.match(check.stdout + check.stderr, /does NOT check out/);
  });
}

test('control: with no failure injected the same ledger packs and checks', (t) => {
  const s = setup(t);
  assert.equal(run(s, ['pack', '--out', s.out]).status, 0);
  assert.equal(run(s, ['pack', '--check', s.out]).status, 0);
});
