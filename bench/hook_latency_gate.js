'use strict';
/**
 * Latency budget for the agent hooks: compares a report of
 * bench/hook_latency_matrix.js with the committed baseline
 * (bench/hook_latency_baseline.json). A case fails when its p95, divided by
 * Node's own start-up time in the same run, is more than `maxIncrease`
 * (0.2 = 20 %) above the baseline. A case missing from the baseline, or from
 * the report, fails too, so the baseline is updated with every new case.
 *
 * The p95 of one case over 40 samples moves about 5 % from run to run, and the whole run moves together by
 * about 4 % (a faster or slower runner changes how the hook and the bare node start-up compare). So the
 * baseline is the median of many runs, not one, and a second rule looks at the run as a whole: the median
 * of ratio / baseline over all cases must stay under `maxMedianIncrease` (0.1), which catches a slowdown
 * that every case shares even when no single case crosses its own limit.
 *
 * A pull request is judged another way (compareSameJob, used by bench/hook_latency_ab.js): the base commit is
 * measured in the same job, on the same runner, interleaved with the head, so the CPU model of the runner
 * cancels out. A case fails when its p50 is more than 15 % AND more than 5 ms slower than the base, or its p95
 * is more than 40 % AND more than 25 ms slower, or the median p50 ratio over all cases is above 1.07. The
 * committed baseline is then only printed, as information.
 *
 *   node bench/hook_latency_gate.js report.json [--baseline bench/hook_latency_baseline.json] [--max-increase 0.2]
 *   node bench/hook_latency_gate.js report.json [more.json ...] --update-baseline   write the median ratio of the reports as the baseline
 */

const fs = require('fs');
const path = require('path');

const key = (r) => r.agent + ' | ' + r.case;

function median(xs) {
  const v = xs.slice().sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** 0 when every case is within budget, 1 otherwise; prints one line per case. */
function compare(report, baseline, maxIncrease, log = () => {}, maxMedianIncrease = 0.1) {
  const base = new Map((baseline.results || []).map((r) => [key(r), r]));
  const seen = new Set();
  let fail = 0;
  for (const r of report.results) {
    seen.add(key(r));
    const b = base.get(key(r));
    if (!b) { log('FAIL ' + key(r) + ': not in the baseline (update it with --update-baseline)'); fail = 1; continue; }
    const limit = b.ratio * (1 + maxIncrease);
    // A ratio that is not a positive number (NaN, null, 0) cannot be checked, so it fails.
    const ok = [r.ratio, b.ratio].every((x) => Number.isFinite(x) && x > 0) && r.ratio <= limit;
    log((ok ? 'ok   ' : 'FAIL ') + key(r) + ': p95 ' + r.p95 + ' ms, ' + r.ratio + 'x node start-up (baseline ' + b.ratio + 'x, limit ' + limit.toFixed(3) + 'x)');
    if (!ok) fail = 1;
  }
  for (const k of base.keys()) if (!seen.has(k)) { log('FAIL ' + k + ': in the baseline but not measured'); fail = 1; }
  const rel = report.results.filter((r) => base.has(key(r)) && Number.isFinite(r.ratio) && r.ratio > 0).map((r) => r.ratio / base.get(key(r)).ratio);
  if (rel.length) {
    const m = median(rel);
    const bad = m > 1 + maxMedianIncrease;
    log((bad ? 'FAIL' : 'ok  ') + ' all cases: median ' + m.toFixed(3) + 'x their baseline (limit ' + (1 + maxMedianIncrease).toFixed(2) + 'x)');
    if (bad) fail = 1;
  }
  return fail;
}

/** The cases of the report that are over their limit (missing ones are not: they cannot be measured again). */
function overLimit(report, baseline, maxIncrease) {
  const base = new Map((baseline.results || []).map((r) => [key(r), r]));
  return report.results.filter((r) => base.has(key(r)) && r.ratio > base.get(key(r)).ratio * (1 + maxIncrease)).map(key);
}

/**
 * Head against base, both measured in the same job. Three rules, each with a limit that run-to-run noise of
 * the same code does not reach (the numbers and the data behind them are in docs/performance.md):
 *   1. p50 of a case: fails when it is above the base by more than `pct` (relative) AND more than `ms`
 *      (absolute); the relative limit alone is noise on a fast case, the absolute one alone on a slow case.
 *   2. p95 of a case: the same, with wider limits (`p95Pct`, `p95Ms`), because the p95 of 40 samples is the
 *      38th of them and moves much more than the median. It catches a change that keeps the usual wait and
 *      makes the slow runs slow. Skipped when neither side has a p95.
 *   3. the whole run: the median over the cases of head p50 / base p50 must stay under 1 + `medianPct`, so a
 *      slowdown shared by every case still fails when no case crosses its own limit (only with 5 cases or
 *      more: fewer cases have no meaningful median).
 * A case that exists in only one side is reported and does not fail (a new case has nothing to compare with;
 * the stored baseline already flags a case that is missing). Returns 0 or 1.
 */
function compareSameJob(head, base, log = () => {}, pct = 0.15, ms = 5, p95Pct = 0.4, p95Ms = 25, medianPct = 0.07) {
  const b = new Map((base.results || []).map((r) => [key(r), r]));
  const seen = new Set();
  const ratios = [];
  let fail = 0;
  const sign = (x) => (x >= 0 ? '+' : '');
  for (const r of head.results) {
    seen.add(key(r));
    const o = b.get(key(r));
    if (!o) { log('note ' + key(r) + ': not in the base, nothing to compare with'); continue; }
    const valid = [r.p50, o.p50].every((x) => Number.isFinite(x) && x > 0);
    const delta = r.p50 - o.p50;
    const rel = valid ? delta / o.p50 : NaN;
    if (valid) ratios.push(r.p50 / o.p50);
    const bad = !valid || (rel > pct && delta > ms);
    log((bad ? 'FAIL ' : 'ok   ') + key(r) + ': p50 ' + r.p50 + ' ms, base ' + o.p50 + ' ms (' + sign(rel) + (rel * 100).toFixed(1) + ' %, ' + sign(delta) + delta.toFixed(1) + ' ms; limit +' + (pct * 100) + ' % and +' + ms + ' ms)');
    if (bad) fail = 1;
    if (r.p95 === undefined && o.p95 === undefined) continue;
    const valid95 = [r.p95, o.p95].every((x) => Number.isFinite(x) && x > 0);
    const d95 = r.p95 - o.p95;
    const rel95 = valid95 ? d95 / o.p95 : NaN;
    const bad95 = !valid95 || (rel95 > p95Pct && d95 > p95Ms);
    if (bad95) log('FAIL ' + key(r) + ': p95 ' + r.p95 + ' ms, base ' + o.p95 + ' ms' + (valid95 ? ' (' + sign(rel95) + (rel95 * 100).toFixed(1) + ' %, ' + sign(d95) + d95.toFixed(1) + ' ms; limit +' + (p95Pct * 100) + ' % and +' + p95Ms + ' ms)' : ' (not a positive number)'));
    if (bad95) fail = 1;
  }
  for (const k of b.keys()) if (!seen.has(k)) log('note ' + k + ': in the base but not in the head');
  // With a handful of cases the median is one of them and the per-case limit already decides.
  if (ratios.length >= 5) {
    const m = median(ratios);
    const bad = m > 1 + medianPct;
    log((bad ? 'FAIL' : 'ok  ') + ' all cases: median p50 ' + m.toFixed(3) + 'x the base (limit ' + (1 + medianPct).toFixed(2) + 'x)');
    if (bad) fail = 1;
  }
  return fail;
}

function main() {
  const args = process.argv.slice(2);
  const files = [];
  for (const a of args) { if (a.startsWith('--')) break; files.push(a); }
  const file = files[0];
  if (!file) { console.error('usage: hook_latency_gate.js report.json [--baseline FILE] [--max-increase 0.2] [--update-baseline]'); process.exit(2); }
  const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
  const baselineFile = opt('--baseline', path.join(__dirname, 'hook_latency_baseline.json'));
  const reports = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  const report = reports[0];
  if (args.includes('--update-baseline')) {
    // Median ratio of each case over all the reports given.
    const ratios = new Map();
    for (const rp of reports) for (const r of rp.results) ratios.set(key(r), (ratios.get(key(r)) || []).concat(r.ratio));
    report.meta = { ...report.meta, reports: reports.length };
    report.results = report.results.map((r) => ({ ...r, ratio: +median(ratios.get(key(r))).toFixed(3) }));
    const out = { _comment: 'Median over many CI runs of the p95 of each hook case divided by the p50 start-up of a bare node in the same run (bench/hook_latency_matrix.js). Update with: node bench/hook_latency_gate.js report1.json report2.json ... --update-baseline', meta: report.meta, results: report.results.map((r) => ({ agent: r.agent, case: r.case, ratio: r.ratio })) };
    fs.writeFileSync(baselineFile, JSON.stringify(out, null, 2) + '\n');
    console.log('wrote ' + baselineFile);
    return;
  }
  process.exitCode = compare(report, JSON.parse(fs.readFileSync(baselineFile, 'utf8')), Number(opt('--max-increase', 0.2)), console.log);
}

if (require.main === module) main();
module.exports = { compare, compareSameJob, overLimit, median };
