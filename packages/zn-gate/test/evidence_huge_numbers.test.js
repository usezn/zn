'use strict';
/*
 * Huge numbers in an evidence record: confidence and latency_us are limited to
 * +/- (2^53 - 1) before hashing, so the Node and Python packages write the same
 * number and a ledger from one verifies in the other. Fake values only.
 */
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const { logEvidence, verifyEvidenceLedger } = require('../lib/evidence');

const MAX = 9007199254740991;
// Same table as HUGE_CASES in the Python parity test.
const CASES = [
  ['confidence', 1e21, MAX],
  ['confidence', 1e300, MAX],
  ['confidence', -1e300, -MAX],
  ['confidence', 9007199254740993, MAX],
  ['confidence', 0.5, 0.5],
  ['confidence', 1e-7, 1e-7],
  ['latency_us', 1e300, MAX],
  ['latency_us', 12345678901234567890, MAX],
  ['latency_us', -12345678901234567890, -MAX],
  ['latency_us', 5, 5],
  ['latency_us', 12.7, 12],
];

for (const [field, value, stored] of CASES) {
  test(`${field} ${value} is stored as ${stored} and the log verifies`, (t) => {
    const dir = tempDir(t, 'zn-ev-huge-');
    const file = path.join(dir, 'evidence.jsonl');
    logEvidence({ agent: 'a', engine: 'e', tool_name: 't', phase: 'p', verdict: 'allow', [field]: value }, file, { noStats: true });
    const rec = JSON.parse(fs.readFileSync(file, 'utf8').trim());
    assert.equal(rec[field], stored);
    assert.equal(verifyEvidenceLedger(file).valid, true);
    // A changed number is still caught.
    rec[field] = rec[field] === 7 ? 8 : 7;
    fs.writeFileSync(file, JSON.stringify(rec) + '\n');
    assert.equal(verifyEvidenceLedger(file).valid, false);
  });
}
