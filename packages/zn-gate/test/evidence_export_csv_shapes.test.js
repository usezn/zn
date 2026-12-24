'use strict';

// CSV shapes of createExporter (lib/evidence_export.js): field quoting, column order and the
// output for an empty log. Uses fake records in a temporary log directory.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createExporter } = require('../lib/evidence_export');
const { EvidenceLedgerError, GENESIS_HASH } = require('../lib/evidence');

const HEADER = 'timestamp,verdict,phase,tool_name,agent_environment,rule,reason,payload_sha256,record_hash,prev_hash,latency_us';

// Simple stand-ins for the chain helpers: one canonical form, the plain JSON text.
const exporter = createExporter({
  trimBytes: (b) => Buffer.from(b.toString('utf8').trim(), 'utf8'),
  canonicalForms: (rec) => [JSON.stringify(rec)],
  genesisHash: GENESIS_HASH,
  recordStart: '{',
  truncatedTailResult: (total, i) => ({ valid: false, total, verified: i, broken_index: i, error: 'truncated' }),
  EvidenceLedgerError,
  testHooks: {},
});

function tmpLog(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-csv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'evidence.jsonl');
}

// Writes fake records chained the way the stand-in canonicalForms expects.
function writeLog(file, records) {
  let prev = GENESIS_HASH;
  const lines = records.map((r) => {
    const base = { ...r, prev_hash: prev };
    const record_hash = crypto.createHash('sha256').update(prev + ':' + JSON.stringify(base)).digest('hex');
    prev = record_hash;
    return JSON.stringify({ ...base, record_hash });
  });
  fs.writeFileSync(file, lines.map((l) => l + '\n').join(''));
  return prev;
}

function fakeRecord(extra = {}) {
  return {
    id: 'rec-1',
    timestamp: '2026-01-01T00:00:00.000Z',
    verdict: 'allow',
    phase: 'tool-call',
    tool_name: 'bash',
    agent_environment: 'example-agent',
    rule: 'RULE_EXAMPLE',
    reason: 'plain',
    payload_sha256: 'a'.repeat(64),
    latency_us: 12,
    ...extra,
  };
}

test('the CSV header lists the columns in a fixed order', () => {
  assert.equal(exporter.CSV_HEADER_LINE, HEADER);
});

test('every field is quoted, and commas, quotes and newlines stay inside the quotes', (t) => {
  const file = tmpLog(t);
  writeLog(file, [fakeRecord({ reason: 'one, two "three"\nfour', tool_name: 'a,b' })]);
  const { content, result } = exporter.exportToString(file, 'csv');
  assert.equal(result.valid, true);
  assert.equal(result.total, 1);
  assert.ok(content.startsWith(HEADER + '\n'));
  const row = content.slice(HEADER.length + 1);
  assert.ok(row.includes('"one, two ""three""\nfour"'));
  assert.ok(row.includes(',"a,b",'));
  assert.ok(row.endsWith('\n'));
});

test('row values follow the header order; missing and null fields are empty quotes; extra fields are left out', (t) => {
  const file = tmpLog(t);
  const rec = fakeRecord({ rule: null, extra_field: 'not exported' });
  delete rec.agent_environment;
  const tip = writeLog(file, [rec]);
  const { content } = exporter.exportToString(file, 'csv');
  const row = content.split('\n')[1];
  const expected = [
    '2026-01-01T00:00:00.000Z', 'allow', 'tool-call', 'bash', '', '', 'plain',
    'a'.repeat(64), tip, GENESIS_HASH, '12',
  ].map((v) => `"${v}"`).join(',');
  assert.equal(row, expected);
  assert.ok(!content.includes('not exported'));
});

test('rows come out in log order, one per record', (t) => {
  const file = tmpLog(t);
  writeLog(file, [fakeRecord({ id: 'r1', tool_name: 'first' }), fakeRecord({ id: 'r2', tool_name: 'second' })]);
  const { content, result } = exporter.exportToString(file, 'csv');
  assert.equal(result.total, 2);
  const lines = content.trimEnd().split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], HEADER);
  assert.ok(lines[1].includes('"first"'));
  assert.ok(lines[2].includes('"second"'));
});

test('an empty log file gives the header line only', (t) => {
  const file = tmpLog(t);
  fs.writeFileSync(file, '');
  const { content, result } = exporter.exportToString(file, 'csv');
  assert.equal(content, HEADER + '\n');
  assert.equal(result.valid, true);
  assert.equal(result.total, 0);
  assert.equal(result.tip_hash, GENESIS_HASH);
});

test('a missing log file gives the header line only', (t) => {
  const file = tmpLog(t);
  const { content, result } = exporter.exportToString(file, 'csv');
  assert.equal(content, HEADER + '\n');
  assert.equal(result.total, 0);
});
