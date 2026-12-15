'use strict';
// The exact bytes of summary.json in an evidence pack (summaryText in lib/evidence_pack.js) for a log
// with no events, with one event, and with several verdicts, agents and rules. Temporary folders and
// invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const GENESIS = '0'.repeat(64);

// Writes a log whose hash chain verifies, from the records' own fields.
function buildLedger(file, specs) {
  let prev = GENESIS;
  const lines = specs.map((spec, i) => {
    const base = { id: `ev_test_${i}`, ...spec, prev_hash: prev };
    const hash = crypto.createHash('sha256').update(prev + ':' + JSON.stringify(base)).digest('hex');
    prev = hash;
    return JSON.stringify({ ...base, record_hash: hash });
  });
  fs.writeFileSync(file, lines.length ? lines.join('\n') + '\n' : '');
}

const rec = (timestamp, extra = {}) => ({
  timestamp,
  agent_environment: 'agent-a',
  phase: 'tool-call',
  tool_name: 'shell',
  payload_sha256: '0'.repeat(64),
  payload_preview: 'example preview',
  verdict: 'allow',
  rule: null,
  reason: null,
  confidence: 1,
  latency_us: 3,
  engine: 'e',
  ...extra,
});

// Builds a pack from the given records and returns summary.json as text.
function packSummary(t, specs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-pack-summary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  buildLedger(path.join(home, 'evidence.jsonl'), specs);
  const out = path.join(dir, 'pack');
  const r = spawnSync(process.execPath, [CLI, 'evidence', 'pack', '--out', out], {
    env: { ...process.env, ZN_HOME: home }, encoding: 'utf8', timeout: 60000,
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return fs.readFileSync(path.join(out, 'summary.json'), 'utf8');
}

// Everything after the generator field, which names the package version.
function afterGenerator(text) {
  assert.ok(text.startsWith('{"generator":'), text);
  const i = text.indexOf(',"period":');
  assert.ok(i > 0, text);
  return text.slice(i + 1);
}

test('summary text: no events gives zero counts, null timestamps and empty count objects', (t) => {
  const text = packSummary(t, []);
  assert.equal(afterGenerator(text),
    '"period":{"since":null,"until":null},"records":0,"undated":0,"undated_included":true,'
    + '"first_timestamp":null,"last_timestamp":null,"verdicts":{},"agents":{},"rules":{}}\n');
  assert.equal(text.split('\n').length, 2, 'one line ending with a newline');
});

test('summary text: one event fills each count with one key and uses its time as first and last', (t) => {
  const text = packSummary(t, [rec('2026-11-01T10:00:00.000Z', { verdict: 'block', rule: 'R-EXAMPLE-1' })]);
  assert.equal(afterGenerator(text),
    '"period":{"since":null,"until":null},"records":1,"undated":0,"undated_included":true,'
    + '"first_timestamp":"2026-11-01T10:00:00.000Z","last_timestamp":"2026-11-01T10:00:00.000Z",'
    + '"verdicts":{"block":1},"agents":{"agent-a":1},"rules":{"R-EXAMPLE-1":1}}\n');
});

test('summary text: one event with no rule leaves the rules object empty', (t) => {
  const text = packSummary(t, [rec('2026-11-01T10:00:00.000Z')]);
  assert.ok(text.endsWith('"verdicts":{"allow":1},"agents":{"agent-a":1},"rules":{}}\n'), text);
});

test('summary text: several event kinds are counted with keys in sorted order', (t) => {
  const text = packSummary(t, [
    rec('2026-11-01T10:00:00.000Z', { verdict: 'warn', rule: 'R-B', agent_environment: 'agent-b' }),
    rec('2026-11-02T10:00:00.000Z', { verdict: 'allow' }),
    rec('2026-11-03T10:00:00.000Z', { verdict: 'block', rule: 'R-A', agent_environment: 'agent-b' }),
    rec('2026-11-04T10:00:00.000Z', { verdict: 'block', rule: 'R-B' }),
    rec('not a time', { verdict: 'allow', rule: '' }),
  ]);
  assert.equal(afterGenerator(text),
    '"period":{"since":null,"until":null},"records":5,"undated":1,"undated_included":true,'
    + '"first_timestamp":"2026-11-01T10:00:00.000Z","last_timestamp":"2026-11-04T10:00:00.000Z",'
    + '"verdicts":{"allow":2,"block":2,"warn":1},"agents":{"agent-a":3,"agent-b":2},"rules":{"R-A":1,"R-B":2}}\n');
  const parsed = JSON.parse(text);
  assert.deepEqual(Object.keys(parsed), ['generator', 'period', 'records', 'undated', 'undated_included',
    'first_timestamp', 'last_timestamp', 'verdicts', 'agents', 'rules']);
});
