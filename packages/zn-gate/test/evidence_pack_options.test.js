'use strict';
// evidence pack: the option checks (validatePackOptions), the check of the target folder
// (packTargetProblem) and the table of record formats (PACK_FORMATS). Temporary folders and invented
// values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { validatePackOptions, packTargetProblem, PACK_FORMATS } = require('../lib/evidence_pack');
const { ocsfEvent } = require('../lib/evidence_export');

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-pack-opts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// validatePackOptions

test('validatePackOptions: no options gives jsonl and no dates', () => {
  assert.deepEqual(validatePackOptions(), { since: null, until: null, format: 'jsonl' });
  assert.deepEqual(validatePackOptions({}), { since: null, until: null, format: 'jsonl' });
  assert.deepEqual(validatePackOptions({ since: null, until: null, format: '' }), { since: null, until: null, format: 'jsonl' });
});

test('validatePackOptions: format is case-insensitive', () => {
  assert.equal(validatePackOptions({ format: 'OCSF' }).format, 'ocsf');
  assert.equal(validatePackOptions({ format: 'JsonL' }).format, 'jsonl');
});

test('validatePackOptions: an unknown format is an error naming the value', () => {
  const r = validatePackOptions({ format: 'csv' });
  assert.deepEqual(r, { error: 'zn-gate: evidence pack supports --format jsonl or ocsf (got "csv").' });
});

test('validatePackOptions: an inherited property name is not a format', () => {
  for (const name of ['constructor', 'toString', '__proto__']) {
    assert.ok(validatePackOptions({ format: name }).error, name);
  }
});

test('validatePackOptions: the echoed format is made printable and cut to 40 characters', () => {
  const r = validatePackOptions({ format: 'a\nbé' + 'x'.repeat(60) });
  const got = /\(got "(.*)"\)\.$/.exec(r.error)[1];
  assert.equal(got.length, 40);
  assert.ok(got.startsWith('a?b?x'));
});

test('validatePackOptions: real dates are returned as given', () => {
  assert.deepEqual(validatePackOptions({ since: '2026-01-01', until: '2026-12-31' }),
    { since: '2026-01-01', until: '2026-12-31', format: 'jsonl' });
  assert.deepEqual(validatePackOptions({ since: '2026-03-05', until: '2026-03-05', format: 'ocsf' }),
    { since: '2026-03-05', until: '2026-03-05', format: 'ocsf' });
});

test('validatePackOptions: leap years follow the calendar', () => {
  assert.equal(validatePackOptions({ since: '2024-02-29' }).since, '2024-02-29');
  assert.equal(validatePackOptions({ since: '2000-02-29' }).since, '2000-02-29');
  assert.ok(validatePackOptions({ since: '2025-02-29' }).error);
  assert.ok(validatePackOptions({ since: '1900-02-29' }).error);
});

test('validatePackOptions: dates that do not exist or have the wrong shape are errors', () => {
  for (const bad of ['2026-13-01', '2026-00-10', '2026-04-31', '2026-01-00', '2026-1-01', '2026/01/01', '2026-01-01T00:00:00Z', '', 'yesterday']) {
    assert.deepEqual(validatePackOptions({ since: bad }),
      { error: `zn-gate: --since must be a real date in the form YYYY-MM-DD (got "${bad}").` }, bad);
    assert.deepEqual(validatePackOptions({ until: bad }),
      { error: `zn-gate: --until must be a real date in the form YYYY-MM-DD (got "${bad}").` }, bad);
  }
});

test('validatePackOptions: a non-string date is an error', () => {
  assert.ok(validatePackOptions({ since: 20260101 }).error.includes('--since'));
  assert.ok(validatePackOptions({ until: {} }).error.includes('--until'));
});

test('validatePackOptions: the echoed date is cut to 40 characters', () => {
  const r = validatePackOptions({ until: '9'.repeat(80) });
  assert.equal(r.error, `zn-gate: --until must be a real date in the form YYYY-MM-DD (got "${'9'.repeat(40)}").`);
});

test('validatePackOptions: since after until is an empty period', () => {
  assert.deepEqual(validatePackOptions({ since: '2026-05-02', until: '2026-05-01' }),
    { error: 'zn-gate: --since is after --until, so the period is empty.' });
});

test('validatePackOptions: the format is checked before the dates', () => {
  const r = validatePackOptions({ format: 'xml', since: 'bad' });
  assert.ok(r.error.includes('--format'));
});

// packTargetProblem

test('packTargetProblem: a missing folder can be used', (t) => {
  const dir = tmpDir(t);
  assert.equal(packTargetProblem(path.join(dir, 'new-pack')), null);
  assert.equal(packTargetProblem(path.join(dir, 'a', 'b', 'c')), null);
});

test('packTargetProblem: an empty folder can be used', (t) => {
  assert.equal(packTargetProblem(tmpDir(t)), null);
});

test('packTargetProblem: a folder with files is refused', (t) => {
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  assert.equal(packTargetProblem(dir), `zn-gate: ${dir} is not empty; choose a new folder.`);
});

test('packTargetProblem: a folder holding only a hidden file is refused', (t) => {
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, '.keep'), '');
  assert.equal(packTargetProblem(dir), `zn-gate: ${dir} is not empty; choose a new folder.`);
});

test('packTargetProblem: a file is refused', (t) => {
  const file = path.join(tmpDir(t), 'pack.txt');
  fs.writeFileSync(file, 'x');
  assert.equal(packTargetProblem(file), `zn-gate: ${file} exists and is not a folder.`);
});

test('packTargetProblem: a path below a file gives the error code', { skip: process.platform === 'win32' && 'checks the POSIX ENOTDIR error code for a path below a file' }, (t) => {
  const file = path.join(tmpDir(t), 'pack.txt');
  fs.writeFileSync(file, 'x');
  const target = path.join(file, 'inner');
  assert.equal(packTargetProblem(target), `zn-gate: cannot use ${target}: ENOTDIR.`);
});

test('packTargetProblem: a link is refused, even to an empty folder', { skip: process.platform === 'win32' && 'symbolic links need extra rights on Windows' }, (t) => {
  const dir = tmpDir(t);
  const real = path.join(dir, 'real');
  fs.mkdirSync(real);
  const link = path.join(dir, 'link');
  fs.symlinkSync(real, link);
  assert.equal(packTargetProblem(link), `zn-gate: ${link} is a link; give the real folder.`);
  const dangling = path.join(dir, 'dangling');
  fs.symlinkSync(path.join(dir, 'missing'), dangling);
  assert.equal(packTargetProblem(dangling), `zn-gate: ${dangling} is a link; give the real folder.`);
});

// PACK_FORMATS

test('PACK_FORMATS: jsonl and ocsf, each with its records file', () => {
  assert.deepEqual(Object.keys(PACK_FORMATS).sort(), ['jsonl', 'ocsf']);
  assert.equal(PACK_FORMATS.jsonl.recordsFile, 'records.jsonl');
  assert.equal(PACK_FORMATS.jsonl.objectsOnly, false);
  assert.equal(PACK_FORMATS.ocsf.recordsFile, 'records.ocsf.jsonl');
  assert.equal(PACK_FORMATS.ocsf.objectsOnly, true);
  for (const f of Object.values(PACK_FORMATS)) assert.equal(typeof f.line, 'function');
});

const SAMPLE = {
  timestamp: '2026-11-01T10:00:00.000Z', agent_environment: 'agent-a', tool_name: 'shell',
  payload_preview: 'example preview', verdict: 'block', rule: 'example-rule', record_hash: 'a'.repeat(64),
};

test('PACK_FORMATS.jsonl: removes payload_preview and keeps the other fields in order', () => {
  const raw = Buffer.from(JSON.stringify(SAMPLE));
  const out = PACK_FORMATS.jsonl.line(raw, JSON.parse(raw), { includePreview: false, index: 0, verified: true });
  const { payload_preview: _p, ...rest } = SAMPLE;
  assert.equal(out.toString('utf8'), JSON.stringify(rest) + '\n');
});

test('PACK_FORMATS.jsonl: with includePreview the raw bytes are kept', () => {
  const raw = Buffer.from('{"payload_preview":"x",  "verdict":"allow"}');
  const out = PACK_FORMATS.jsonl.line(raw, JSON.parse(raw), { includePreview: true, index: 0, verified: true });
  assert.deepEqual(out, Buffer.concat([raw, Buffer.from('\n')]));
});

test('PACK_FORMATS.jsonl: lines without a preview or not an object are kept as they are', () => {
  const noPreview = Buffer.from('{"verdict":"allow" ,"rule":null}');
  assert.equal(PACK_FORMATS.jsonl.line(noPreview, JSON.parse(noPreview), { includePreview: false }).toString(),
    '{"verdict":"allow" ,"rule":null}\n');
  const notJson = Buffer.from('not a json line');
  assert.equal(PACK_FORMATS.jsonl.line(notJson, undefined, { includePreview: false }).toString(), 'not a json line\n');
});

test('PACK_FORMATS.ocsf: writes the same event as the ocsf export', () => {
  const raw = Buffer.from(JSON.stringify(SAMPLE));
  for (const includePreview of [false, true]) {
    const ctx = { includePreview, index: 7, verified: true };
    const out = PACK_FORMATS.ocsf.line(raw, SAMPLE, ctx).toString('utf8');
    assert.equal(out, JSON.stringify(ocsfEvent(SAMPLE, 7, true, includePreview)) + '\n');
    assert.ok(out.endsWith('\n'));
    assert.equal(out.indexOf('\n'), out.length - 1);
  }
});
