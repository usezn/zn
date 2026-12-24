// Tests of .github/scripts/windows-check-pass.mjs: summary parsing, row status, the run with a fake test runner,
// the findings template, and that every test file of every row exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROWS, REPO, parseSummary, verdict, selectRows, runRow, formatLine, fill } from './windows-check-pass.mjs';

const TEMPLATE = path.join(REPO, '.github', 'windows-check-pass', 'sheet-template.md');
const WORKFLOW = path.join(REPO, '.github', 'workflows', 'windows-check-pass.yml');

test('parseSummary reads the counts of the spec and TAP summaries', () => {
  assert.deepEqual(parseSummary('ℹ tests 12\nℹ pass 10\nℹ fail 0\nℹ skipped 2\n'), { tests: 12, pass: 10, fail: 0, skipped: 2, cancelled: 0, todo: 0 });
  assert.deepEqual(parseSummary('# tests 3\n# pass 3\n# fail 0\n# skipped 0\n'), { tests: 3, pass: 3, fail: 0, skipped: 0, cancelled: 0, todo: 0 });
  assert.deepEqual(parseSummary('# tests 5\n# pass 2\n# fail 0\n# cancelled 1\n# skipped 1\n# todo 1\n'), { tests: 5, pass: 2, fail: 0, skipped: 1, cancelled: 1, todo: 1 });
  assert.deepEqual(parseSummary('\x1b[34mℹ tests 1\x1b[39m\nℹ pass 1\n'), { tests: 1, pass: 1, fail: 0, skipped: 0, cancelled: 0, todo: 0 });
  assert.equal(parseSummary('no summary here'), null);
});

test('verdict: PASS only for a clean run, PARTIAL for skips, FAIL for everything else', () => {
  assert.equal(verdict(0, { tests: 5, pass: 5, fail: 0, skipped: 0 }), 'PASS');
  assert.equal(verdict(0, { tests: 5, pass: 3, fail: 0, skipped: 2 }), 'PARTIAL');
  assert.equal(verdict(1, { tests: 5, pass: 4, fail: 1, skipped: 0 }), 'FAIL');
  assert.equal(verdict(0, { tests: 5, pass: 4, fail: 1, skipped: 0 }), 'FAIL');
  assert.equal(verdict(1, { tests: 5, pass: 5, fail: 0, skipped: 0 }), 'FAIL');
  assert.equal(verdict(0, { tests: 0, pass: 0, fail: 0, skipped: 0 }), 'FAIL');
  assert.equal(verdict(0, null), 'FAIL');
  assert.equal(verdict(null, null), 'FAIL');
});

test('verdict: a cancelled test, a row where nothing passed, or counts that do not add up never count as a pass', () => {
  const v = (o) => verdict(0, { tests: 5, pass: 5, fail: 0, skipped: 0, cancelled: 0, todo: 0, ...o });
  assert.equal(v({}), 'PASS');
  assert.equal(v({ pass: 4, cancelled: 1 }), 'FAIL');
  assert.equal(v({ pass: 0, skipped: 5 }), 'FAIL', 'every test skipped');
  assert.equal(v({ pass: 0, todo: 5 }), 'FAIL', 'every test todo');
  assert.equal(v({ pass: 4 }), 'FAIL', 'one test is not accounted for');
  assert.equal(v({ pass: 6 }), 'FAIL', 'more passes than tests');
  assert.equal(v({ pass: 4, todo: 1 }), 'PARTIAL');
  assert.equal(verdict(0, parseSummary('# tests 5\n')), 'FAIL', 'a summary cut after its first line');
});

test('runRow says why a row without failed tests did not pass', () => {
  const row = (stdout) => runRow(ROWS[1], { spawn: fakeSpawn({ status: 0, stdout, stderr: '' }) });
  const say = (stdout, re) => { const r = row(stdout); assert.equal(r.status, 'FAIL'); assert.match(r.note, re); assert.match(formatLine(r), /FAIL .*note="/); };
  say('# tests 4\n# pass 3\n# cancelled 1\n', /1 test\(s\) cancelled/);
  say('# tests 4\n# pass 0\n# skipped 4\n', /checked nothing/);
  say('# tests 4\n# pass 3\n', /do not add up/);
});

test('rows: unique ids, no duplicate test files, selectRows rejects an unknown id', () => {
  assert.equal(new Set(ROWS.map((r) => r.id)).size, ROWS.length);
  for (const row of ROWS) assert.equal(new Set(row.tests).size, row.tests.length, row.id);
  assert.equal(selectRows('all').length, ROWS.length);
  assert.equal(selectRows(undefined).length, ROWS.length);
  assert.deepEqual(selectRows('JUNCTION').map((r) => r.id), ['JUNCTION']);
  assert.throws(() => selectRows('NOPE'), /unknown row "NOPE"/);
});

test('every test file of every row exists in the repository', () => {
  for (const row of ROWS) {
    for (const t of row.tests) assert.ok(fs.existsSync(path.join(REPO, t)), `${row.id}: ${t} is missing`);
  }
});

test('the template has a marker for every field of every row, and the workflow lists every row', () => {
  const template = fs.readFileSync(TEMPLATE, 'utf8');
  const workflow = fs.readFileSync(WORKFLOW, 'utf8');
  for (const row of ROWS) {
    for (const f of ['status', 'tests', 'skipped']) assert.ok(template.includes(`{{${row.id}.${f}}}`), `${row.id}.${f} not in the template`);
    assert.ok(workflow.includes(`- ${row.id}`), `${row.id} is not an option of the workflow`);
  }
});

function fakeSpawn(reply) {
  const calls = [];
  const fn = (file, args, o) => { calls.push({ file, args, o }); return reply; };
  fn.calls = calls;
  return fn;
}

test('runRow runs node --test from the package folder with the row files and writes the log', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'wcp-'));
  try {
    const spawn = fakeSpawn({ status: 0, stdout: 'ℹ tests 4\nℹ pass 4\nℹ fail 0\nℹ skipped 0\n', stderr: '' });
    const r = runRow(ROWS[0], { outDir: out, spawn });
    assert.equal(r.status, 'PASS');
    assert.equal(r.tests, 4);
    assert.equal(spawn.calls.length, 1);
    assert.equal(spawn.calls[0].args[0], '--test');
    assert.equal(spawn.calls[0].args.length, ROWS[0].tests.length + 1);
    assert.ok(spawn.calls[0].o.cwd.endsWith(path.join('packages', 'zn-gate')));
    assert.match(fs.readFileSync(path.join(out, 'LAUNCHER.log'), 'utf8'), /tests 4/);
    assert.equal(formatLine(r), 'WINCHECK LAUNCHER PASS tests=4 pass=4 fail=0 skipped=0');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('runRow: skipped tests give PARTIAL, a failure gives FAIL, a missing summary or a spawn error gives FAIL with a note', () => {
  const partial = runRow(ROWS[1], { spawn: fakeSpawn({ status: 0, stdout: 'ℹ tests 4\nℹ pass 2\nℹ fail 0\nℹ skipped 2\n', stderr: '' }) });
  assert.equal(partial.status, 'PARTIAL');
  assert.match(partial.note, /2 test\(s\) skipped/);
  const failed = runRow(ROWS[1], { spawn: fakeSpawn({ status: 1, stdout: 'ℹ tests 4\nℹ pass 3\nℹ fail 1\nℹ skipped 0\n', stderr: '' }) });
  assert.equal(failed.status, 'FAIL');
  const none = runRow(ROWS[1], { spawn: fakeSpawn({ status: 0, stdout: 'garbage', stderr: '' }) });
  assert.equal(none.status, 'FAIL');
  assert.match(none.note, /no test summary/);
  const err = runRow(ROWS[1], { spawn: fakeSpawn({ status: null, error: Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), stdout: '', stderr: '' }) });
  assert.equal(err.status, 'FAIL');
  assert.match(err.note, /ETIMEDOUT/);
});

test('runRow: a missing test file fails the row without starting node', () => {
  const spawn = fakeSpawn({ status: 0, stdout: '', stderr: '' });
  const r = runRow({ id: 'X', title: 'x', tests: ['packages/zn-gate/test/does_not_exist.test.js'] }, { spawn });
  assert.equal(r.status, 'FAIL');
  assert.match(r.note, /missing test files: packages\/zn-gate\/test\/does_not_exist\.test\.js/);
  assert.equal(spawn.calls.length, 0);
});

test('fill replaces known markers and writes "not run" for the rest', () => {
  const rows = [{ id: 'JUNCTION', status: 'PASS', tests: 9, pass: 9, fail: 0, skipped: 0, seconds: 7, note: '' }];
  const out = fill('{{run.os}} | {{JUNCTION.status}} | {{JUNCTION.tests}} | {{JUNCTION.note}} | {{LAUNCHER.status}}', rows, { os: 'Windows_NT' });
  assert.equal(out, 'Windows_NT | PASS | 9 | - | not run');
});

test('the shipped template fills without leaving a marker behind', () => {
  const rows = ROWS.map((r) => ({ id: r.id, status: 'PASS', tests: 1, pass: 1, fail: 0, skipped: 0, seconds: 1, note: '' }));
  const out = fill(fs.readFileSync(TEMPLATE, 'utf8'), rows, { date: 'd', os: 'o', node: 'n', sha: 's', run: 'r' });
  assert.ok(!/\{\{/.test(out));
  assert.ok(!/not run/.test(out));
});
