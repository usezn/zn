'use strict';

// Keeps the Node side of test/fixtures/command_corpus_rust_parity.json fresh. The file is read by the Rust test
// tests/command_corpus_parity.rs, which compares the gateway rules (src/engine/rules.rs) with these Node decisions.
// The command strings are test data: they are never run.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { checkCommand } = require('../lib/destructive');

const doc = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'command_corpus_rust_parity.json'), 'utf8'));

test('the Rust parity corpus holds the current Node decision of every command', () => {
  assert.ok(doc.cases.length >= 150);
  const stale = [];
  for (const c of doc.cases) {
    const r = checkCommand(c.cmd);
    if (r.verdict !== c.node_verdict || (c.node_verdict === 'block' && r.rule !== c.node_rule)) {
      stale.push(`${c.id}: file ${c.node_verdict}/${c.node_rule}, Node ${r.verdict}/${r.rule}`);
    }
  }
  assert.deepEqual(stale, [], 'the corpus is stale; update the node_* fields and re-check the Rust status of these cases');
});

test('every case has a status, and a finding names its kind', () => {
  const ids = new Set();
  for (const c of doc.cases) {
    assert.ok(!ids.has(c.id), `duplicate id ${c.id}`);
    ids.add(c.id);
    assert.ok(['agree', 'scope', 'finding', 'reason_finding'].includes(c.status), c.id);
    if (c.status === 'finding' || c.status === 'reason_finding') {
      assert.ok(Object.hasOwn(doc.finding_kinds, c.finding), c.id);
    }
    if (c.status === 'reason_finding') assert.equal(c.node_verdict, c.rust_verdict, c.id);
  }
});
