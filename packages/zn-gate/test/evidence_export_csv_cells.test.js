'use strict';
// How the csv export writes single cells: commas, double quotes and line breaks stay inside one
// quoted cell, and empty or missing values are written as an empty quoted cell.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { logEvidence, exportEvidenceLedger } = require('../lib/evidence');

const HEADERS = [
  'timestamp', 'verdict', 'phase', 'tool_name', 'agent_environment', 'rule', 'reason',
  'payload_sha256', 'record_hash', 'prev_hash', 'latency_us',
];

function tmpLedger(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-csv-cells-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'evidence.jsonl');
}

function write(file, extra) {
  const rec = logEvidence({
    agent: 'test-agent', phase: 'tool-call', tool_name: 'tool', payload: 'payload',
    verdict: 'block', latency_us: 5, engine: 'test', ...extra,
  }, file, { noStats: true });
  assert.ok(rec, 'record written');
  return rec;
}

// A small RFC 4180 reader: every cell is quoted, "" is one quote, and line breaks inside
// quotes belong to the cell.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '"') {
      let cell = '';
      i++;
      for (;;) {
        if (text[i] === '"' && text[i + 1] === '"') { cell += '"'; i += 2; } else if (text[i] === '"') { i++; break; } else { cell += text[i++]; }
      }
      row.push(cell);
    } else {
      let end = i;
      while (end < text.length && text[end] !== ',' && text[end] !== '\n') end++;
      row.push(text.slice(i, end));
      i = end;
    }
    if (text[i] === ',') { i++; continue; }
    if (text[i] === '\n') { rows.push(row); row = []; i++; }
  }
  if (row.length) rows.push(row);
  return rows;
}

function cells(file) {
  const out = exportEvidenceLedger(file, 'csv');
  assert.equal(out.valid, true);
  const rows = parseCsv(out.content);
  assert.deepEqual(rows[0], HEADERS);
  return { content: out.content, rows: rows.slice(1).map((r) => Object.fromEntries(HEADERS.map((h, k) => [h, r[k]]))) };
}

test('csv cell: commas stay inside one quoted cell', (t) => {
  const file = tmpLedger(t);
  write(file, { reason: 'one, two,three', rule: 'RULE,A' });
  const { content, rows } = cells(file);
  assert.ok(content.includes('"one, two,three"'));
  assert.ok(content.includes('"RULE,A"'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reason, 'one, two,three');
  assert.equal(rows[0].rule, 'RULE,A');
  assert.equal(rows[0].latency_us, '5');
});

test('csv cell: double quotes at the start, at the end and alone are doubled', (t) => {
  const file = tmpLedger(t);
  write(file, { reason: '"quoted" start', rule: 'end"' });
  write(file, { reason: '""' });
  const { content, rows } = cells(file);
  assert.ok(content.includes('"""quoted"" start"'));
  assert.ok(content.includes('"end"""'));
  assert.ok(content.includes(',""""""'));
  assert.deepEqual(rows.map((r) => r.reason), ['"quoted" start', '""']);
  assert.equal(rows[0].rule, 'end"');
});

test('csv cell: line breaks are kept as they are inside the quoted cell', (t) => {
  const file = tmpLedger(t);
  write(file, { reason: 'line one\nline two' });
  write(file, { reason: 'line one\r\nline two' });
  const { content, rows } = cells(file);
  assert.ok(content.includes('"line one\nline two"'));
  assert.ok(content.includes('"line one\r\nline two"'));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.reason), ['line one\nline two', 'line one\r\nline two']);
});

test('csv cell: a leading carriage return gets a single quote, a leading line feed does not', (t) => {
  const file = tmpLedger(t);
  write(file, { reason: '\rstarts with CR' });
  write(file, { reason: '\nstarts with LF' });
  const { content, rows } = cells(file);
  assert.ok(content.includes(`"'\rstarts with CR"`));
  assert.ok(content.includes('"\nstarts with LF"'));
  assert.deepEqual(rows.map((r) => r.reason), ["'\rstarts with CR", '\nstarts with LF']);
});

test('csv cell: empty and missing values are an empty quoted cell, zero is kept', (t) => {
  const file = tmpLedger(t);
  write(file, { reason: '', rule: '', latency_us: 0 });
  write(file, { reason: undefined, rule: null });
  const { content, rows } = cells(file);
  const lines = content.split('\n');
  assert.equal(lines.length, 4);
  assert.equal(lines[3], '');
  for (const line of lines.slice(1, 3)) assert.ok(line.includes(',"","",'), line);
  assert.ok(lines[1].endsWith(',"0"'), lines[1]);
  for (const r of rows) {
    assert.equal(r.rule, '');
    assert.equal(r.reason, '');
  }
  assert.equal(rows[0].latency_us, '0');
  assert.equal(rows[1].latency_us, '5');
});
