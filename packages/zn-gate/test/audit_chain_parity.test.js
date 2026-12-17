'use strict';

// The Node evidence verifier and the Python one (and the Rust audit chain, see
// src/audit/chain_parity_tests.rs) read the same fixture logs and must give the same verdict
// and the same class of reason. Fixtures and expected verdicts: tests/fixtures/audit-chain-parity.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { verifyEvidenceLedger, GENESIS_HASH } = require('../lib/evidence');

const DIR = path.join(__dirname, '..', '..', '..', 'tests', 'fixtures', 'audit-chain-parity');
const EXPECTED = JSON.parse(fs.readFileSync(path.join(DIR, 'expected.json'), 'utf8'));

function kindOf(r) {
  if (r.valid) return null;
  if (r.truncated_tail) return 'cut_tail';
  const e = r.error || '';
  if (e.startsWith('Invalid UTF-8')) return 'invalid_utf8';
  if (e.startsWith('Malformed')) return 'malformed';
  if (e.startsWith('Broken chain link')) return 'chain_link';
  if (e.startsWith('Tamper detected')) return 'tamper';
  return 'other: ' + e;
}

for (const [name, want] of Object.entries(EXPECTED.scenarios)) {
  test(`fixture ${name}`, () => {
    const r = verifyEvidenceLedger(path.join(DIR, name + '.jsonl'));
    assert.equal(r.valid, want.valid, JSON.stringify(r));
    assert.equal(kindOf(r), want.kind);
    assert.equal(r.valid ? null : r.broken_index, want.broken_index);
  });
}

// Writes a chain the same way both packages do (sha256(prev + ':' + compact JSON of the record)).
function writeLarge(file, n, { eol = '\n', tamperAt = -1 } = {}) {
  const fd = fs.openSync(file, 'w');
  let prev = GENESIS_HASH;
  let buf = [];
  for (let i = 0; i < n; i++) {
    const rec = {
      id: `ev_example_${i}`, timestamp: '2026-01-01T00:00:00.000Z', agent_environment: 'example', phase: 'tool-call',
      tool_name: 'bash', payload_sha256: crypto.createHash('sha256').update(`example-${i}`).digest('hex'),
      payload_preview: `example-${i}`, verdict: 'allow', rule: '', reason: '', confidence: 1, latency_us: 0,
      engine: 'example', prev_hash: prev,
    };
    const hash = crypto.createHash('sha256').update(prev + ':' + JSON.stringify(rec)).digest('hex');
    if (i === tamperAt) rec.verdict = 'block'; // edit after hashing
    buf.push(JSON.stringify({ ...rec, record_hash: hash }) + eol);
    prev = hash;
    if (buf.length === 5000) { fs.writeSync(fd, buf.join('')); buf = []; }
  }
  if (buf.length) fs.writeSync(fd, buf.join(''));
  fs.closeSync(fd);
}

test('a 200000-record log verifies, and a change in the middle is found at its record', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-chain-parity-'));
  try {
    const n = EXPECTED.large.records;
    const ok = path.join(dir, 'ok.jsonl');
    writeLarge(ok, n);
    const r = verifyEvidenceLedger(ok);
    assert.equal(r.valid, true, r.error);
    assert.equal(r.total, n);
    const bad = path.join(dir, 'bad.jsonl');
    writeLarge(bad, n, { tamperAt: EXPECTED.large.tamper_index, eol: '\r\n' });
    const b = verifyEvidenceLedger(bad);
    assert.equal(b.valid, false);
    assert.equal(kindOf(b), EXPECTED.large.tamper_kind);
    assert.equal(b.broken_index, EXPECTED.large.tamper_index);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
