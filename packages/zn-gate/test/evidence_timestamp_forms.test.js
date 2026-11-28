'use strict';
// Evidence timestamps: the Python package used to write "+00:00" with microseconds; Node writes "Z" with
// milliseconds. Every reader takes both, so a log written by either (or a mix) is dated, packed and exported.
// Temporary folders and invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { PassThrough } = require('stream');
const { timesketchMicros } = require('../lib/evidence_export');
const evidence = require('../lib/evidence');
const { writeEvidenceExport } = evidence;

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const GENESIS = '0'.repeat(64);

function buildLedger(file, stamps) {
  let prev = GENESIS;
  const lines = stamps.map((timestamp, i) => {
    const base = { id: `ev_forms_${i}`, timestamp, verdict: 'allow', tool_name: 'shell', prev_hash: prev };
    const hash = crypto.createHash('sha256').update(prev + ':' + JSON.stringify(base)).digest('hex');
    prev = hash;
    return JSON.stringify({ ...base, record_hash: hash });
  });
  fs.writeFileSync(file, lines.join('\n') + '\n');
}

function setup(t, stamps) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-forms-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const log = path.join(home, 'evidence.jsonl');
  buildLedger(log, stamps);
  return { dir, home, log };
}

const run = (home, args) => spawnSync(process.execPath, [CLI, 'evidence', ...args], {
  env: { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: home }, encoding: 'utf8', timeout: 60000,
});

const MIXED = [
  '2026-11-02T10:00:00.123Z',
  '2026-11-02T10:00:01.123456+00:00',
  '2026-11-03T08:30:00Z',
  '2026-11-03T08:30:01+00:00',
];

test('timesketchMicros: Z and +00:00 give the same microseconds', () => {
  assert.equal(timesketchMicros('2026-11-02T10:00:00.123456+00:00'), timesketchMicros('2026-11-02T10:00:00.123456Z'));
  assert.equal(timesketchMicros('2026-11-02T10:00:00+00:00'), timesketchMicros('2026-11-02T10:00:00Z'));
  assert.equal(timesketchMicros('1970-01-01T00:00:00+00:00'), '0');
  assert.equal(timesketchMicros('2026-11-02T10:00:00+02:00'), '');
  assert.equal(timesketchMicros('2026-11-02T10:00:00'), '');
});

test('a mixed log verifies and pack --since/--until keeps every record of both forms', (t) => {
  const s = setup(t, MIXED);
  assert.equal(evidence.verifyEvidenceLedger(s.log).valid, true);
  const out = path.join(s.dir, 'pack');
  const res = run(s.home, ['pack', '--out', out, '--since', '2026-11-02', '--until', '2026-11-03']);
  assert.equal(res.status, 0, res.stderr);
  const summary = JSON.parse(fs.readFileSync(path.join(out, 'summary.json')));
  assert.equal(summary.records, 4);
  assert.equal(summary.undated, 0);
  const lines = fs.readFileSync(path.join(out, 'records.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 4);
});

async function exportText(file, format) {
  const out = new PassThrough();
  const parts = [];
  out.on('data', (d) => parts.push(d));
  const result = await writeEvidenceExport(file, format, out);
  out.end();
  return { text: Buffer.concat(parts).toString('utf8'), result };
}

test('ocsf and timesketch-csv export date every record of a mixed log', async (t) => {
  const s = setup(t, MIXED);
  const oc = await exportText(s.log, 'ocsf');
  assert.equal(oc.result.valid, true);
  const events = oc.text.trim().split(String.fromCharCode(10)).map((l) => JSON.parse(l));
  assert.equal(events.length, 4);
  for (const ev of events) {
    assert.notEqual(ev.time, 0, JSON.stringify(ev));
    assert.notEqual(ev.unmapped.zn_time_unmapped, true, JSON.stringify(ev));
  }
  assert.equal(events[0].time, Date.parse(MIXED[0]));
  assert.equal(events[1].time, Date.parse('2026-11-02T10:00:01.123Z'));
  const csv = await exportText(s.log, 'timesketch-csv');
  const rows = csv.text.trim().split(String.fromCharCode(10)).slice(1);
  assert.equal(rows.length, 4);
  for (const row of rows) assert.match(row, /"Z?[0-9]{4}-[^"]*","[0-9]{16}",/, row);
});

test('a new record is written with the Z form', (t) => {
  const s = setup(t, MIXED);
  const f = path.join(s.dir, 'new.jsonl');
  evidence.logEvidence({ verdict: 'allow', tool_name: 'shell', payload: 'x' }, f);
  const rec = JSON.parse(fs.readFileSync(f, 'utf8').trim().split('\n')[0]);
  assert.match(rec.timestamp, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
});
