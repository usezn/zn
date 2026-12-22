// Tests for release-required-checks.mjs: run with `node --test .github/scripts/release-required-checks.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_LIST, DEFAULT_WORKFLOWS, parseList, jobNames, templateRegex, lint, parseRows, verify,
} from './release-required-checks.mjs';

const REQUIRED = ['A tests', 'B (ubuntu-latest)', 'Public facts'];
const row = (name, conclusion = 'success', status = 'completed', app = 'github-actions') => [name, status, conclusion, app].join('\t');
const tsv = (...rows) => rows.join('\n') + '\n';

test('the list file parses and has no duplicates', () => {
  const names = parseList(readFileSync(DEFAULT_LIST, 'utf8'));
  assert.ok(names.length >= 8);
  assert.equal(new Set(names).size, names.length);
});

test('every name in the real list matches a job name in the real workflows (a renamed job breaks here)', () => {
  const required = parseList(readFileSync(DEFAULT_LIST, 'utf8'));
  const texts = readdirSync(DEFAULT_WORKFLOWS).filter((f) => /\.ya?ml$/.test(f)).map((f) => readFileSync(path.join(DEFAULT_WORKFLOWS, f), 'utf8'));
  assert.deepEqual(lint(required, texts), []);
});

test('the real list covers the checks of the rulesets', () => {
  const required = parseList(readFileSync(DEFAULT_LIST, 'utf8'));
  for (const n of ['Public facts', 'Lint (eslint, ruff, mypy)', 'build, test, clippy, fmt', 'Node.js 18.x tests & benchmarks']) {
    assert.ok(required.includes(n), n);
  }
});

test('parseList drops comments and blank lines, and refuses an empty or duplicated list', () => {
  assert.deepEqual(parseList('# c\n\nA\nB # note\r\n'), ['A', 'B']);
  assert.throws(() => parseList('# only a comment\n'), /empty/);
  assert.throws(() => parseList('A\nA\n'), /twice/);
});

test('jobNames reads names, falls back to the job id, and expands nothing', () => {
  const wf = [
    'name: x', 'on: push', 'jobs:',
    '  one:', '    name: First job', '    runs-on: ubuntu-latest',
    '  two:', '    runs-on: ubuntu-latest', '    steps:', '      - name: not a job name',
    '  three:', '    name: "Matrix ${{ matrix.v }} (${{ matrix.os }})"  # c',
    'env:', '  name: nope',
  ].join('\n');
  assert.deepEqual(jobNames(wf), ['First job', 'two', 'Matrix ${{ matrix.v }} (${{ matrix.os }})']);
});

test('templateRegex matches matrix expansions exactly and nothing else', () => {
  const r = templateRegex('Node.js ${{ matrix.node-version }} tests & benchmarks');
  assert.ok(r.test('Node.js 18.x tests & benchmarks'));
  assert.ok(!r.test('Node.js tests & benchmarks'));
  assert.ok(!r.test('xNode.js 18.x tests & benchmarks!'));
  assert.ok(templateRegex('build, test, clippy, fmt').test('build, test, clippy, fmt'));
  assert.ok(!templateRegex('Public facts').test('Public facts 2'));
});

test('lint reports a required name no job produces', () => {
  const wf = 'jobs:\n  a:\n    name: A tests\n';
  const errors = lint(['A tests', 'Renamed job'], [wf]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Renamed job/);
});

test('verify passes when every required check succeeded and nothing else failed', () => {
  const rows = parseRows(tsv(row('A tests'), row('B (ubuntu-latest)'), row('Public facts'), row('Extra', 'skipped'), row('More', 'neutral')));
  assert.deepEqual(verify(REQUIRED, rows), []);
});

test('verify fails when no check ran', () => {
  assert.match(verify(REQUIRED, parseRows('')).join('\n'), /no checks ran/);
});

test('verify fails on a missing required check even when every other check passed', () => {
  const errors = verify(REQUIRED, parseRows(tsv(row('A tests'), row('B (ubuntu-latest)'), row('Unrelated'))));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /missing: Public facts/);
});

test('verify does not accept skipped or neutral for a required check', () => {
  for (const c of ['skipped', 'neutral']) {
    const errors = verify(REQUIRED, parseRows(tsv(row('A tests'), row('B (ubuntu-latest)'), row('Public facts', c))));
    assert.ok(errors.some((e) => /did not succeed: Public facts/.test(e)), c);
  }
});

test('verify needs the exact matrix name', () => {
  const errors = verify(REQUIRED, parseRows(tsv(row('A tests'), row('B (windows-latest)'), row('Public facts'))));
  assert.ok(errors.some((e) => /missing: B \(ubuntu-latest\)/.test(e)));
});

test('verify still rejects any failing, cancelled or unfinished run, required or not', () => {
  const base = [row('A tests'), row('B (ubuntu-latest)'), row('Public facts')];
  assert.ok(verify(REQUIRED, parseRows(tsv(...base, row('Other', 'failure')))).length > 0);
  assert.ok(verify(REQUIRED, parseRows(tsv(...base, row('Other', 'cancelled')))).length > 0);
  assert.ok(verify(REQUIRED, parseRows(tsv(...base, row('Other', '', 'in_progress')))).length > 0);
  assert.ok(verify(REQUIRED, parseRows(tsv(...base, row('Other', 'timed_out')))).length > 0);
});

test('verify requires the check to come from GitHub Actions', () => {
  const errors = verify(REQUIRED, parseRows(tsv(row('A tests'), row('B (ubuntu-latest)'), row('Public facts', 'success', 'completed', 'some-other-app'))));
  assert.ok(errors.some((e) => /did not succeed: Public facts/.test(e)));
});

test('verify accepts a rerun: one failed run of a required name does not hide a later success, but the failure still blocks', () => {
  const rows = parseRows(tsv(row('A tests', 'failure'), row('A tests'), row('B (ubuntu-latest)'), row('Public facts')));
  const errors = verify(REQUIRED, rows);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /A tests \(completed\/failure\)/);
});

const wfWithName = (v) => 'name: x\non: push\njobs:\n  one:\n    name: ' + v + '\n    runs-on: ubuntu-latest\n';

test('a plain job name ends at the first " #": a quote inside it does not hide the comment (same as GitHub)', () => {
  assert.deepEqual(jobNames(wfWithName('deploy "x #y" # note')), ['deploy "x']);
  assert.deepEqual(jobNames(wfWithName("Don't deploy # note")), ["Don't deploy"]);
  assert.deepEqual(jobNames(wfWithName('deploy a#b')), ['deploy a#b']);
});

test('a quoted job name keeps a hash inside its quotes and drops the comment after them', () => {
  assert.deepEqual(jobNames(wfWithName('"deploy #y" # note')), ['deploy #y']);
  assert.deepEqual(jobNames(wfWithName("'it''s #1' # note")), ["it's #1"]);
  assert.deepEqual(jobNames(wfWithName('"a \\" #b" # note')), ['a " #b']);
  assert.deepEqual(jobNames(wfWithName('"x" # "y"')), ['x']);
});

test('a double-quoted job name resolves the YAML escapes', () => {
  assert.deepEqual(jobNames(wfWithName('"a\\tb"')), ['a\tb']);
  assert.deepEqual(jobNames(wfWithName('"a\\\\b \\"c\\" \\/ d"')), ['a\\b "c" / d']);
  assert.deepEqual(jobNames(wfWithName('"\\x41\\u00e9\\U0001F600\\0"')), ['Aé\u{1F600}\0']);
  assert.deepEqual(jobNames(wfWithName('"a\\ b \\_ \\N"')), ['a b \u00a0 \u0085']);
  assert.deepEqual(jobNames(wfWithName("'a\\tb'")), ['a\\tb']);
});

test('an invalid YAML escape is kept as written', () => {
  assert.deepEqual(jobNames(wfWithName('"a\\qb \\xZZ"')), ['a\\qb \\xZZ']);
});

test('a job name without a comment is read whole', () => {
  assert.deepEqual(jobNames(wfWithName('Run tests (${{ matrix.os }})')), ['Run tests (${{ matrix.os }})']);
});

// A workflow that checks out only some files must also fetch what the scripts it runs import, or the run
// stops with ERR_MODULE_NOT_FOUND. No CI job runs those steps before the release itself.
const ROOT = path.join(DEFAULT_WORKFLOWS, '..', '..');

// The script and everything it imports by a relative path, as repository paths.
function importClosure(script, seen = new Set()) {
  if (seen.has(script)) return seen;
  seen.add(script);
  if (!/\.[cm]?js$/.test(script)) return seen;
  const text = readFileSync(path.join(ROOT, script), 'utf8');
  for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const base = path.posix.join(path.posix.dirname(script), m[1]);
    const found = [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, `${base}/index.js`]
      .find((p) => existsSync(path.join(ROOT, p)) && statSync(path.join(ROOT, p)).isFile());
    assert.ok(found, `${script} imports ${m[1]}, which does not exist`);
    importClosure(found, seen);
  }
  return seen;
}

// The checkout steps of one job: where each one goes and, for a sparse checkout, what it fetches.
function checkouts(job) {
  return job.split(/^ {6}- /m).filter((s) => /uses:\s*actions\/checkout@/.test(s)).map((step) => {
    const dir = /^\s+path:\s*(\S+)/m.exec(step)?.[1].replace(/^\.\//, '') ?? '';
    const sparse = /^( +)sparse-checkout:[ \t]*(.*)\n((?:\1 +\S.*\n?)*)/m.exec(step);
    if (!sparse) return { dir, entries: null };
    const lines = /^[|>]/.test(sparse[2]) ? sparse[3].split('\n') : [sparse[2]];
    return { dir, entries: lines.map((l) => l.trim().replace(/^\//, '').replace(/\/$/, '')).filter(Boolean) };
  });
}

test('every sparse checkout fetches the scripts its job runs, with everything they import', () => {
  const checked = [];
  const missing = [];
  for (const file of readdirSync(DEFAULT_WORKFLOWS).filter((f) => /\.ya?ml$/.test(f)).sort()) {
    const text = readFileSync(path.join(DEFAULT_WORKFLOWS, file), 'utf8').replace(/\r\n/g, '\n');
    const jobs = text.slice(text.search(/^jobs:/m)).split(/^(?= {2}[A-Za-z0-9_-]+:\s*(?:#.*)?$)/m);
    for (const job of jobs) {
      const steps = checkouts(job);
      if (!steps.some((s) => s.entries)) continue;
      const run = job.split('\n').filter((l) => !/^\s*#/.test(l) && !/^\s*(sparse-checkout:\s*)?\.github\/\S*$/.test(l)).join('\n')
        .replace(/\$\{\{\s*github\.workspace\s*\}\}|\$\{?GITHUB_WORKSPACE\}?/g, '.');
      for (const m of run.matchAll(/([^\s"'=()]*)\.github\/scripts\/([\w./-]+\.(?:[cm]?js|py|sh))/g)) {
        const dir = m[1].replace(/^(\.\/)+/, '').replace(/\/$/, '');
        const script = `.github/scripts/${m[2]}`;
        const from = steps.filter((s) => s.dir === dir);
        assert.ok(from.length > 0, `${file}: cannot tell which checkout ${m[0]} comes from`);
        if (from.some((s) => !s.entries)) continue;
        checked.push(`${file}: ${script}`);
        for (const needed of importClosure(script)) {
          if (!from.some((s) => s.entries.some((e) => needed === e || needed.startsWith(`${e}/`)))) {
            missing.push(`${file}: the sparse checkout for ${script} lacks ${needed}`);
          }
        }
      }
    }
  }
  assert.deepEqual([...new Set(missing)], []);
  // The test must be looking at something: these two run from a sparse checkout.
  assert.ok(checked.includes('tag-release.yml: .github/scripts/release-required-checks.mjs'), checked.join('\n'));
  assert.ok(checked.includes('release.yml: .github/scripts/npm-dist-tag-plan.mjs'), checked.join('\n'));
});
