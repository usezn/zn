'use strict';
// evidence pack summary: the earliest and latest timestamp, and how many records are earlier than the record
// before them (the clock went back). Informational only: the pack and its chain check never fail for it.
// Temporary folders and invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const GENESIS = '0'.repeat(64);

function rec(timestamp) {
  return {
    timestamp,
    agent_environment: 'agent-a',
    phase: 'tool-call',
    tool_name: 'shell',
    payload_sha256: '0'.repeat(64),
    payload_preview: 'preview text',
    verdict: 'allow',
    rule: null,
    reason: null,
    confidence: 1,
    latency_us: 3,
    engine: 'e',
  };
}

function buildLedger(file, specs) {
  let prev = GENESIS;
  const lines = [];
  specs.forEach((spec, i) => {
    const base = { id: `ev_test_${i}`, ...spec, prev_hash: prev };
    const hash = crypto.createHash('sha256').update(prev + ':' + JSON.stringify(base)).digest('hex');
    lines.push(JSON.stringify({ ...base, record_hash: hash }));
    prev = hash;
  });
  fs.writeFileSync(file, lines.join('\n') + '\n');
}

function summaryOf(specs) {
  const home = fs.mkdtempSync(path.join(process.env.ZN_HOME, 'case-'));
  buildLedger(path.join(home, 'evidence.jsonl'), specs);
  const out = path.join(home, 'pack');
  const res = spawnSync(process.execPath, [CLI, 'evidence', 'pack', '--out', out], {
    env: { ...process.env, ZN_HOME: home }, encoding: 'utf8', timeout: 60000,
  });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'));
}

test('the pack reports the earliest and latest timestamp and counts the times that go back', () => {
  const s = summaryOf([
    rec('2026-11-20T12:00:00.000Z'),
    rec('2026-11-20T12:05:00.000Z'),
    rec('2026-11-20T10:10:00.000Z'),
    rec('2026-11-20T10:15:00.000Z'),
    rec('2026-11-20T10:20:00.000Z'),
    rec('not a time'),
  ]);
  assert.equal(s.first_timestamp, '2026-11-20T12:00:00.000Z', 'first and last keep file order');
  assert.equal(s.last_timestamp, '2026-11-20T10:20:00.000Z');
  assert.equal(s.min_timestamp, '2026-11-20T10:10:00.000Z');
  assert.equal(s.max_timestamp, '2026-11-20T12:05:00.000Z');
  assert.equal(s.time_regressions, 1);
  assert.equal(s.undated, 1);
});

test('a pack without dated records has no range and no regressions', () => {
  const s = summaryOf([rec('not a time')]);
  assert.equal(s.min_timestamp, null);
  assert.equal(s.max_timestamp, null);
  assert.equal(s.time_regressions, 0);
});
