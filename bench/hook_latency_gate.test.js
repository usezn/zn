'use strict';
// The hook latency budget: a case over the limit, a new case and a case that disappeared all fail.
const test = require('node:test');
const assert = require('node:assert/strict');
const { compare } = require('./hook_latency_gate');

const base = { results: [{ agent: 'codex', case: 'PreToolUse Bash', ratio: 2 }, { agent: 'cursor', case: 'postToolUse MCP 1 KB', ratio: 3 }] };
const report = (a, b, extra = []) => ({ results: [{ agent: 'codex', case: 'PreToolUse Bash', p95: 1, ratio: a }, { agent: 'cursor', case: 'postToolUse MCP 1 KB', p95: 1, ratio: b }, ...extra] });

test('within 20 % passes, above fails', () => {
  assert.equal(compare(report(2.39, 3.0), base, 0.2), 0);
  assert.equal(compare(report(2.41, 3.0), base, 0.2), 1);
  assert.equal(compare(report(1.0, 1.0), base, 0.2), 0, 'faster is fine');
});

test('a case missing from either side fails', () => {
  assert.equal(compare(report(2, 3, [{ agent: 'claude-code', case: 'new', p95: 1, ratio: 1 }]), base, 0.2), 1);
  assert.equal(compare({ results: [report(2, 3).results[0]] }, base, 0.2), 1);
});

test('a ratio that is not a positive number fails', () => {
  assert.equal(compare(report(NaN, 3.0), base, 0.2), 1);
  assert.equal(compare(report(null, 3.0), base, 0.2), 1);
  assert.equal(compare(report(0, 3.0), base, 0.2), 1);
  const badBase = { results: [{ ...base.results[0], ratio: null }, base.results[1]] };
  assert.equal(compare(report(2, 3.0), badBase, 0.2), 1);
});

test('a slowdown every case shares fails even when no case crosses its own limit', () => {
  const b = { results: Array.from({ length: 5 }, (_, i) => ({ agent: 'a', case: 'c' + i, ratio: 2 })) };
  const run = (x) => ({ results: b.results.map((r) => ({ agent: r.agent, case: r.case, p95: 1, ratio: x })) });
  assert.equal(compare(run(2.18), b, 0.2), 0, '9 % everywhere is run-to-run noise');
  assert.equal(compare(run(2.3), b, 0.2), 1, '15 % everywhere is a regression (each case is under its 20 % limit)');
});

test('one noisy case does not move the median of the run', () => {
  const b = { results: Array.from({ length: 5 }, (_, i) => ({ agent: 'a', case: 'c' + i, ratio: 2 })) };
  const r = { results: b.results.map((x, i) => ({ agent: x.agent, case: x.case, p95: 1, ratio: i === 0 ? 2.39 : 2 })) };
  assert.equal(compare(r, b, 0.2), 0);
});

// Pull requests: the head against the base commit measured in the same job.
const { compareSameJob } = require('./hook_latency_gate');

const rep = (...p50) => ({ results: p50.map((x, i) => ({ agent: 'a', case: 'c' + i, p50: x })) });

test('same job: equal, faster and a small change pass', () => {
  assert.equal(compareSameJob(rep(60, 100), rep(60, 100)), 0);
  assert.equal(compareSameJob(rep(40), rep(60)), 0, 'faster is fine');
  assert.equal(compareSameJob(rep(63), rep(60)), 0, '+5 % is noise');
});

test('same job: a case fails only when it is over both the relative and the absolute limit', () => {
  assert.equal(compareSameJob(rep(70), rep(60)), 1, '+16.7 % and +10 ms');
  assert.equal(compareSameJob(rep(65.5), rep(60)), 0, '+9 % and +5.5 ms: under the relative limit');
  assert.equal(compareSameJob(rep(7.5), rep(5)), 0, '+50 % but +2.5 ms: under the absolute limit');
  assert.equal(compareSameJob(rep(180), rep(160)), 0, '+12.5 % and +20 ms: under the relative limit');
  assert.equal(compareSameJob(rep(69.1), rep(60)), 1, '+15.2 % and +9.1 ms');
  assert.equal(compareSameJob(rep(10.4, 70), rep(9, 60)), 1, 'one failing case fails the run');
});

test('same job: a case in only one side does not fail; a bad number does', () => {
  assert.equal(compareSameJob(rep(60, 100), rep(60)), 0, 'new case');
  assert.equal(compareSameJob(rep(60), rep(60, 100)), 0, 'removed case');
  assert.equal(compareSameJob(rep(NaN), rep(60)), 1);
  assert.equal(compareSameJob(rep(60), rep(0)), 1);
});

test('same job: the limits can be changed', () => {
  assert.equal(compareSameJob(rep(66), rep(60), () => {}, 0.05, 1), 1);
  assert.equal(compareSameJob(rep(70), rep(60), () => {}, 0.3, 5), 0);
});

// p95 and the whole run. `full` builds a report with a p50 and a p95 per case.
const full = (...pairs) => ({ results: pairs.map(([p50, p95], i) => ({ agent: 'a', case: 'c' + i, p50, p95 })) });
const many = (n, p50, p95) => full(...Array.from({ length: n }, () => [p50, p95]));

test('same job: an unchanged p50 with a much slower p95 fails', () => {
  assert.equal(compareSameJob(full([60, 500]), full([60, 70])), 1, 'p95 70 -> 500 ms');
  assert.equal(compareSameJob(full([60, 500], [60, 70]), full([60, 70], [60, 70])), 1, 'one case is enough');
});

test('same job: the p95 needs both the relative and the absolute limit', () => {
  assert.equal(compareSameJob(full([60, 90]), full([60, 70])), 0, '+28 % and +20 ms');
  assert.equal(compareSameJob(full([60, 99]), full([60, 70])), 1, '+41 % and +29 ms');
  assert.equal(compareSameJob(full([10, 21]), full([10, 12])), 0, '+75 % but +9 ms');
  assert.equal(compareSameJob(full([100, 260]), full([100, 240])), 0, '+8 % but +20 ms');
  assert.equal(compareSameJob(full([60, 500]), rep(60)), 1, 'a p95 on one side only cannot be compared');
  assert.equal(compareSameJob(full([60, NaN]), full([60, 70])), 1, 'a p95 that is not a number fails');
});

test('same job: a small slowdown on every case fails by the median', () => {
  assert.equal(compareSameJob(many(10, 64, 74), many(10, 60, 70)), 0, '+6.7 % everywhere is under the limit');
  assert.equal(compareSameJob(many(10, 64.5, 75), many(10, 60, 70)), 1, '+7.5 % (+4.5 ms) everywhere: no case fails by itself, the median does');
  assert.equal(compareSameJob(many(10, 66, 77), many(10, 60, 70)), 1, '+10 % everywhere');
});

test('same job: noise of the same code on both sides passes', () => {
  // Differences like the ones measured with 4 rounds of 10 runs of the same commit against itself:
  // p50 within -4 % and +4 %, p95 within -20 % and +15 %.
  const base = full([67.7, 73], [65.5, 72], [66.7, 71], [68.4, 72], [80.5, 86], [64.9, 69], [70.8, 75], [82.6, 92], [68.9, 71], [77, 84], [89.3, 111], [74.2, 80]);
  const head = full([67.6, 74.2], [68.1, 72.6], [67.1, 72.6], [65.6, 70.4], [80.8, 86.7], [64.9, 68.9], [69.5, 75], [84.2, 92.4], [67.7, 70.9], [77.1, 83.7], [92.2, 100], [75.6, 80.4]);
  assert.equal(compareSameJob(head, base), 0);
  assert.equal(compareSameJob(base, head), 0, 'and the other way round');
});

test('same job: the whole-run limit can be changed', () => {
  assert.equal(compareSameJob(many(5, 62, 72), many(5, 60, 70)), 0);
  assert.equal(compareSameJob(many(5, 62, 72), many(5, 60, 70), () => {}, 0.15, 5, 0.4, 25, 0.02), 1);
  assert.equal(compareSameJob(many(4, 64.5, 75), many(4, 60, 70)), 0, 'under 5 cases there is no median, only the per-case limits');
});
