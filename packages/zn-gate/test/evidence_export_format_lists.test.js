'use strict';
// The export format lists and manifestText from lib/evidence_export.js, checked directly, and the
// format names the Python CLI accepts for `evidence --export --format`. Invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EXPORT_FORMATS, EVENT_FORMATS, manifestText } = require('../lib/evidence_export');

const PY_CLI = path.resolve(__dirname, '..', '..', 'zn-gate-py', 'src', 'zn_gate', 'cli.py');

test('format lists: every event format is also an export format', () => {
  assert.ok(EVENT_FORMATS.size > 0);
  for (const name of EVENT_FORMATS) {
    assert.ok(EXPORT_FORMATS.includes(name), `${name} is missing from EXPORT_FORMATS`);
  }
});

test('format lists: every name is a lowercase string without spaces', () => {
  for (const name of [...EXPORT_FORMATS, ...EVENT_FORMATS]) {
    assert.equal(typeof name, 'string');
    assert.ok(name.length > 0);
    assert.equal(name, name.toLowerCase(), `${name} is not lowercase`);
    assert.ok(!/\s/.test(name), `${name} contains a space`);
  }
  assert.equal(new Set(EXPORT_FORMATS).size, EXPORT_FORMATS.length, 'EXPORT_FORMATS has duplicates');
});

test('format lists: the Python CLI offers the same export formats', () => {
  const src = fs.readFileSync(PY_CLI, 'utf8');
  const m = src.match(/ev_parser\.add_argument\(\s*"--format"[^)]*?choices=\[([^\]]*)\]/);
  assert.ok(m, 'evidence --format choices not found in the Python CLI');
  const pyFormats = [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
  assert.deepEqual(pyFormats, EXPORT_FORMATS);
});

function sampleInput() {
  return {
    format: 'jsonl',
    source: '/tmp/example/evidence.jsonl',
    res: {
      total: 2,
      valid: true,
      broken_index: null,
      first_timestamp: '2026-01-01T00:00:00.000Z',
      last_timestamp: '2026-01-01T00:00:01.000Z',
      tip_record_hash: 'a'.repeat(64),
    },
    exportSha256: 'b'.repeat(64),
    generator: 'zn-gate 0.0.0-test',
  };
}

test('manifestText: same input gives the same text, ending with one newline', () => {
  const first = manifestText(sampleInput());
  const second = manifestText(sampleInput());
  assert.equal(first, second);
  assert.ok(first.endsWith('\n'));
  assert.ok(!first.endsWith('\n\n'));
  const parsed = JSON.parse(first);
  assert.equal(parsed.format, 'jsonl');
  assert.equal(parsed.records, 2);
  assert.equal(parsed.chain_verified, true);
  assert.equal(parsed.chain_break_index, null);
});
