'use strict';

// zn-gate stats: these tests must never count into the real ~/.zn/stats.json.
process.env.ZN_STATS = 'off';
// docs/auto-allow-read-only.md describes the evidence record of an auto-allowed call, the `zn-gate evidence` output
// and the interactive install. Each claim is checked here against the code, so the page cannot drift from it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const autoAllow = require('../lib/hooks/auto-allow');
const runner = require('../lib/hooks/runner');
const adapter = require('../lib/agents/claude-code');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');

const root = path.resolve(__dirname, '..');
const doc = fs.readFileSync(path.resolve(root, '..', '..', 'docs', 'auto-allow-read-only.md'), 'utf8');
const cli = fs.readFileSync(path.join(root, 'bin', 'cli.js'), 'utf8');
const broker = fs.readFileSync(path.join(root, 'lib', 'broker', 'cli.js'), 'utf8');

test('the rule name in the page is the one the code records', () => {
  assert.equal(autoAllow.EVIDENCE_RULE, 'auto-allow-read-only');
  assert.match(doc, /with the rule `auto-allow-read-only`/);
});

test('an auto-allowed call is written as one allow record with that rule, its time and the project folder', (t) => {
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

test('the record holds the command with secret values replaced, cut to a short preview', (t) => {
  const home = tempDir(t, 'zn-doc-aa-redact-');
  const fake = 'sk-' + '0'.repeat(40);
  const command = '/usr/bin/grep -n ' + fake + ' ' + 'long-argument-'.repeat(20);
  assert.equal(autoAllow.recordAllowed({ toolName: 'Bash', input: { command }, cwd: '/opt/example/app' }, 'claude-code', home), true);
  const text = fs.readFileSync(path.join(home, '.zn', 'evidence.jsonl'), 'utf8');
  assert.ok(!text.includes(fake), 'the secret value is not in the record');
  const rec = JSON.parse(text.trim());
  assert.ok(rec.payload_preview.startsWith('/usr/bin/grep -n [REDACTED_OPENAI_KEY] '), 'the record holds the command as sent, the secret replaced');
  assert.ok(rec.payload_preview.length <= 120, 'the command is cut to a short preview');
  assert.ok(command.length > 120);
  assert.match(doc, /the command as the agent sent it \(with secret values replaced, and cut to a short preview\)/);
});

test('a secret that crosses the 120-character cut is replaced before the cut, so no part of it is kept', (t) => {
  const home = tempDir(t, 'zn-doc-aa-cut-');
  const fake = 'sk-' + '0'.repeat(40);
  const prefix = '/usr/bin/grep -n ' + 'x'.repeat(90 - '/usr/bin/grep -n '.length - 1) + ' ';
  const command = prefix + fake + ' notes.txt';
  assert.equal(prefix.length, 90);
  assert.ok(prefix.length < 120 && prefix.length + fake.length > 120, 'the secret starts before the cut and ends after it');
  assert.equal(autoAllow.recordAllowed({ toolName: 'Bash', input: { command }, cwd: '/opt/example/app' }, 'claude-code', home), true);
  const rec = JSON.parse(fs.readFileSync(path.join(home, '.zn', 'evidence.jsonl'), 'utf8').trim());
  assert.ok(rec.payload_preview.includes('[REDACTED_OPENAI_KEY]'), 'the preview carries the redaction marker');
  assert.ok(!rec.payload_preview.includes('sk-0'), 'no start of the secret survives the cut');
  assert.ok(rec.payload_preview.length <= 120);
});

test('while another process holds the log, the write is skipped and the call is still allowed', (t) => {
  const home = tempDir(t, 'zn-doc-aa-lock-');
  const log = path.join(home, '.zn', 'evidence.jsonl');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  // A fresh lock owned by someone else: younger than the stale limit, so the writer waits, gives up and writes nothing.
  fs.writeFileSync(log + '.lock', 'another-writer');
  assert.doesNotThrow(() => autoAllow.recordAllowed({ toolName: 'Bash', input: { command: 'ls' }, cwd: home }, 'claude-code', home));
  const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  assert.equal(text.trim(), '', 'no record is kept');
  assert.equal(fs.readFileSync(log + '.lock', 'utf8'), 'another-writer', 'the other writer keeps its lock');
  assert.match(doc, /for example while another process holds it/);
});

test('the auto-allow step writes no record for a call it does not allow', { skip: process.platform === 'win32' && 'auto-allow is not supported on Windows' }, async (t) => {
  const home = tempDir(t, 'zn-doc-aa-deny-');
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  fs.writeFileSync(path.join(home, '.zn', 'config.json'), JSON.stringify({ hooks: { autoAllow: true } }));
  const cwd = path.join(home, 'proj');
  fs.mkdirSync(cwd);
  for (const command of ['/usr/bin/ls | sh', 'rm -rf x']) {
    const raw = { session_id: 's1', cwd, permission_mode: 'default', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command, description: 'x' } };
    const res = await runner.handle(adapter, raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', home });
    assert.equal(res.output, null, command + ' gets the usual question');
  }
  const log = path.join(home, '.zn', 'evidence.jsonl');
  const recs = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  assert.equal(recs.filter((r) => r.rule === 'auto-allow-read-only').length, 0);
  assert.match(doc, /The auto-allow step writes no record for a call it does not allow/);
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
