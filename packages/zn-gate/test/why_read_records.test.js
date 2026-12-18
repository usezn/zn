'use strict';

// Direct tests of readRecords and runWhy from lib/why.js, without spawning the CLI.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { logEvidence } = require('../lib/evidence');
const { runWhy, readRecords } = require('../lib/why');

function tempLog() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-why-read-'));
  return path.join(dir, 'evidence.jsonl');
}

function capture(file) {
  const out = { stdout: '', stderr: '' };
  const io = {
    file,
    stdout: (s) => { out.stdout += s; },
    stderr: (s) => { out.stderr += s; },
    znCommand: (c) => 'zn ' + c,
  };
  return { out, io };
}

test('readRecords returns null when the log file does not exist', () => {
  const file = tempLog();
  assert.equal(readRecords(file), null);
  assert.equal(fs.existsSync(file), false);
});

test('readRecords returns both records of a two-line log', () => {
  const file = tempLog();
  const a = logEvidence({ agent: 'claude-code', tool_name: 'Bash', payload: 'ls', verdict: 'allow' }, file, { noStats: true });
  const b = logEvidence({ agent: 'claude-code', tool_name: 'Bash', payload: 'pwd', verdict: 'block', rule: 'hook-pre_tool-policy' }, file, { noStats: true });
  const data = readRecords(file);
  assert.equal(data.damaged, 0);
  assert.equal(data.records.length, 2);
  assert.deepEqual(data.records.map((r) => r.id), [a.id, b.id]);
});

test('readRecords skips blank lines and counts damaged ones', () => {
  const file = tempLog();
  fs.writeFileSync(file, '{"id":"x1","verdict":"allow"}\n\nnot json\n[1,2]\n{"id":"x2","verdict":"block"}\n');
  const data = readRecords(file);
  assert.deepEqual(data.records.map((r) => r.id), ['x1', 'x2']);
  assert.equal(data.damaged, 2);
});

test('runWhy on an empty log prints the empty-state sentence and exits 1', () => {
  const file = tempLog();
  fs.writeFileSync(file, '');
  const { out, io } = capture(file);
  assert.equal(runWhy([], io), 1);
  assert.equal(out.stdout, '');
  assert.equal(out.stderr, 'zn why: the evidence log is empty, so there is nothing to explain.\n');
});

test('runWhy with no log file says no block has been recorded and exits 1', () => {
  const file = tempLog();
  const { out, io } = capture(file);
  assert.equal(runWhy([], io), 1);
  assert.equal(out.stdout, '');
  assert.match(out.stderr, /there is no evidence log yet/);
});

test('runWhy explains the last block of a two-line log through the stdout callback', () => {
  const file = tempLog();
  logEvidence({ agent: 'claude-code', tool_name: 'Bash', payload: 'ls', verdict: 'allow' }, file, { noStats: true });
  const b = logEvidence({ agent: 'claude-code', phase: 'hook-pre_tool', tool_name: 'Bash', payload: 'pwd', verdict: 'block', rule: 'hook-pre_tool-policy' }, file, { noStats: true });
  const { out, io } = capture(file);
  assert.equal(runWhy([], io), 0, out.stderr);
  assert.equal(out.stderr, '');
  assert.match(out.stdout, /^zn blocked this/);
  assert.ok(out.stdout.includes(b.id));
});
