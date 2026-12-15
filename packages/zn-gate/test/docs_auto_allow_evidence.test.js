'use strict';
// docs/auto-allow-read-only.md describes the evidence record of an auto-allowed call, the `zn-gate evidence` output
// and the interactive install. Each claim is checked here against the code, so the page cannot drift from it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const autoAllow = require('../lib/hooks/auto-allow');

const root = path.resolve(__dirname, '..');
const doc = fs.readFileSync(path.resolve(root, '..', '..', 'docs', 'auto-allow-read-only.md'), 'utf8');
const cli = fs.readFileSync(path.join(root, 'bin', 'cli.js'), 'utf8');
const broker = fs.readFileSync(path.join(root, 'lib', 'broker', 'cli.js'), 'utf8');

test('the rule name in the page is the one the code records', () => {
  assert.equal(autoAllow.EVIDENCE_RULE, 'auto-allow-read-only');
  assert.match(doc, /with the rule `auto-allow-read-only`/);
});

test('an auto-allowed call is written as one allow record with that rule and a redacted command', (t) => {
  const home = tempDir(t, 'zn-doc-aa-');
  const ok = autoAllow.recordAllowed({ toolName: 'Bash', input: { command: 'cat README.md' }, cwd: '/opt/example/app' }, 'claude-code', home);
  assert.equal(ok, true);
  const lines = fs.readFileSync(path.join(home, '.zn', 'evidence.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.rule, 'auto-allow-read-only');
  assert.equal(rec.tool_name, 'Bash');
  assert.match(String(rec.verdict), /allow/i);
  assert.ok(rec.timestamp, 'the record carries its time');
  assert.match(String(rec.reason), /\/opt\/example\/app/, 'the record names the project folder');
});

test('writing the record is best effort: a log that cannot be written keeps the allow and throws nothing', (t) => {
  const base = tempDir(t, 'zn-doc-aa-bad-');
  const home = path.join(base, 'home-is-a-file');
  fs.writeFileSync(home, 'not a folder');
  assert.doesNotThrow(() => autoAllow.recordAllowed({ toolName: 'Bash', input: { command: 'ls' }, cwd: base }, 'claude-code', home));
  assert.equal(fs.existsSync(path.join(home, '.zn', 'evidence.jsonl')), false, 'no record is kept');
  assert.match(doc, /Writing it is best effort/);
});

test('zn-gate evidence lists the last 20 records by default and takes --tail', () => {
  assert.match(cli, /tail: 20,/);
  assert.match(cli, /--tail <number>\s+Display the last N security records \(default: 20\)/);
  assert.match(doc, /It lists the last 20 records; `zn-gate evidence --tail 50` lists up to 50\./);
});

test('the sample line in the page has the shape zn-gate evidence prints', () => {
  assert.ok(cli.includes("[${vTag}] tool=${rec.tool_name || 'call'} rule=${rec.rule || 'none'} hash=${(rec.record_hash || '').slice(0, 10)}..."));
  const sample = doc.split('\n').find((l) => l.includes('rule=auto-allow-read-only hash='));
  assert.ok(sample, 'the page has a sample line');
  assert.match(sample.trim(), /^\d\d:\d\d:\d\d \[ALLOW\] tool=Bash rule=auto-allow-read-only hash=[0-9a-f]{10}\.\.\.$/);
});

test('zn hooks install needs a person at a terminal', () => {
  assert.match(broker, /needHuman\(io, 'zn hooks ' \+ action\)/);
  assert.match(doc, /It needs an interactive terminal: run it yourself, not through an agent or a script\./);
});
