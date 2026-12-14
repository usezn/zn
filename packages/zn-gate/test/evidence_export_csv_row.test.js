'use strict';

// One CSV row of createExporter (lib/evidence_export.js) built from a single record: cells of
// mixed types, a missing cell and a cell that holds a line break, all in the same row. Uses fake
// records in a temporary log directory.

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-csv-row-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'evidence.jsonl');
}

// Writes one fake record chained the way the stand-in canonicalForms expects; returns its hash.
function writeOne(file, rec) {
  const base = { ...rec, prev_hash: GENESIS_HASH };
  const record_hash = crypto.createHash('sha256').update(GENESIS_HASH + ':' + JSON.stringify(base)).digest('hex');
  fs.writeFileSync(file, JSON.stringify({ ...base, record_hash }) + '\n');
  return record_hash;
}

// Exports the log as CSV and returns the text after the header line.
function rowText(file) {
  const { content, result } = exporter.exportToString(file, 'csv');
  assert.equal(result.valid, true);
  assert.equal(result.total, 1);
  assert.ok(content.startsWith(HEADER + '\n'), content);
  return content.slice(HEADER.length + 1);
}

test('csv row: numbers, booleans, objects and arrays become their plain text in quotes', (t) => {
  const file = tmpLog(t);
  const tip = writeOne(file, {
    timestamp: 1767225600000,
    verdict: true,
    phase: false,
    tool_name: ['bash', 'sh'],
    agent_environment: { name: 'example-agent' },
    rule: 0,
    reason: 'plain text',
    payload_sha256: 'a'.repeat(64),
    latency_us: 12.5,
  });
  const expected = [
    '1767225600000', 'true', 'false', 'bash,sh', '[object Object]', '0', 'plain text',
    'a'.repeat(64), tip, GENESIS_HASH, '12.5',
  ].map((v) => `"${v}"`).join(',');
  assert.equal(rowText(file), expected + '\n');
});

test('csv row: a negative number gets the leading single quote like any text that starts with -', (t) => {
  const file = tmpLog(t);
  writeOne(file, { timestamp: '2026-01-01T00:00:00.000Z', verdict: 'allow', latency_us: -3 });
  assert.ok(rowText(file).endsWith(`,"'-3"\n`));
});

test('csv row: a missing cell in the middle keeps every later cell in its column', (t) => {
  const file = tmpLog(t);
  const tip = writeOne(file, {
    timestamp: '2026-01-01T00:00:00.000Z',
    verdict: 'block',
    phase: 'tool-call',
    // tool_name is missing
    agent_environment: 'example-agent',
    rule: 'RULE_EXAMPLE',
    reason: 'plain',
    payload_sha256: 'b'.repeat(64),
    latency_us: 7,
  });
  const expected = [
    '2026-01-01T00:00:00.000Z', 'block', 'tool-call', '', 'example-agent', 'RULE_EXAMPLE', 'plain',
    'b'.repeat(64), tip, GENESIS_HASH, '7',
  ].map((v) => `"${v}"`).join(',');
  assert.equal(rowText(file), expected + '\n');
});

test('csv row: mixed types, a missing cell and a line break together in one row', (t) => {
  const file = tmpLog(t);
  const tip = writeOne(file, {
    timestamp: '2026-01-01T00:00:00.000Z',
    verdict: 'block',
    phase: null,
    tool_name: 'bash',
    agent_environment: 'example-agent',
    // rule is missing
    reason: 'first line\nsecond line',
    payload_sha256: 'c'.repeat(64),
    latency_us: 0,
  });
  const row = rowText(file);
  const expected = [
    '2026-01-01T00:00:00.000Z', 'block', '', 'bash', 'example-agent', '', 'first line\nsecond line',
    'c'.repeat(64), tip, GENESIS_HASH, '0',
  ].map((v) => `"${v}"`).join(',');
  assert.equal(row, expected + '\n');
  // The line break stays inside the quoted cell: the row's text holds exactly one break inside
  // the cell and the one that ends the row.
  assert.equal(row.split('\n').length, 3);
  assert.ok(row.includes(',"first line\nsecond line",'));
});
