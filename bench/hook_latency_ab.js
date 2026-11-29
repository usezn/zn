#!/usr/bin/env node
'use strict';
/**
 * Hook latency of a change against its base commit, measured in the same job on the same machine.
 *
 *   node bench/hook_latency_ab.js --base-root DIR --json out.json [--rounds 4] [--runs 10]
 *                                 [--baseline bench/hook_latency_baseline.json] [--pct 0.15] [--ms 5]
 *                                 [--p95-pct 0.4] [--p95-ms 25] [--median-pct 0.07]
 *
 * DIR is a checkout of the base commit (a git worktree). Each round measures the hook of this checkout and
 * the hook of DIR with bench/hook_latency_matrix.js (the same benchmark and script for both), one after the
 * other, and the order flips every round (head/base, base/head, ...), so a runner that slows down or speeds
 * up during the job treats both sides alike. The samples of all the rounds are pooled per case.
 *
 * The run fails when a case is slower than the base by more than --pct and --ms at the p50, or by more than
 * --p95-pct and --p95-ms at the p95, or when the median p50 ratio over all cases is above 1 + --median-pct
 * (hook_latency_gate.js compareSameJob). The committed baseline only adds an informational block: runner CPUs
 * differ so much (48 to 78 ms for the same code) that it cannot decide a pull request. If the base cannot be
 * measured (for instance a base without the hook runner), the stored baseline decides, as it did before.
 * The JSON report has the shape of hook_latency_matrix.js, with the base numbers and both commits in it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const gate = require('./hook_latency_gate');

const arg = (name, def) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : def; };
const BASE_ROOT = arg('--base-root', null);
const ROUNDS = Number(arg('--rounds', 4));
const RUNS = Number(arg('--runs', 10));
const JSON_OUT = arg('--json', null);
const BASELINE = arg('--baseline', path.join(__dirname, 'hook_latency_baseline.json'));
const PCT = Number(arg('--pct', 0.15));
const MS = Number(arg('--ms', 5));
const P95_PCT = Number(arg('--p95-pct', 0.4));
const P95_MS = Number(arg('--p95-ms', 25));
const MEDIAN_PCT = Number(arg('--median-pct', 0.07));
const ROOT = path.resolve(__dirname, '..');
const MATRIX = path.join(__dirname, 'hook_latency_matrix.js');

// Nearest-rank percentile, as in hook_latency_matrix.js.
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
const sortNum = (xs) => xs.slice().sort((a, b) => a - b);
const git = (cwd, args) => { try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };

/** One short matrix run of the hook code in `root`. */
function runSide(root, file) {
  execFileSync(process.execPath, [MATRIX, '--runs', String(RUNS), '--json', file, '--keep-samples', '--root', root], { stdio: ['ignore', 'ignore', 'inherit'], maxBuffer: 1 << 26 });
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Pool the samples of the rounds into one report, with the ratio over the pooled bare Node start-up. */
function pool(reports) {
  const bare = sortNum(reports.flatMap((r) => r.meta.bareSamples));
  const nodeP50 = +pct(bare, 50).toFixed(1);
  const byCase = new Map();
  for (const rp of reports) for (const r of rp.results) {
    const k = r.agent + ' | ' + r.case;
    if (!byCase.has(k)) byCase.set(k, { agent: r.agent, case: r.case, times: [] });
    byCase.get(k).times.push(...r.times);
  }
  const results = [...byCase.values()].map((c) => {
    const t = sortNum(c.times);
    const p95 = +pct(t, 95).toFixed(1);
    return { agent: c.agent, case: c.case, p50: +pct(t, 50).toFixed(1), p95, ratio: +(p95 / nodeP50).toFixed(3), samples: t.length };
  });
  const meta = { ...reports[0].meta, bareNodeP50: nodeP50, runs: reports.length * RUNS };
  delete meta.bareSamples;
  return { meta, results };
}

function main() {
  if (!BASE_ROOT) { console.error('usage: hook_latency_ab.js --base-root DIR --json out.json [--rounds 4] [--runs 10]'); process.exit(2); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-hookab-'));
  const heads = [];
  const bases = [];
  let baseError = null;
  try {
    for (let i = 0; i < ROUNDS; i++) {
      const order = i % 2 === 0 ? ['head', 'base'] : ['base', 'head'];
      for (const side of order) {
        if (side === 'base' && baseError) continue;
        try {
          (side === 'head' ? heads : bases).push(runSide(side === 'head' ? ROOT : BASE_ROOT, path.join(dir, side + i + '.json')));
        } catch (err) {
          if (side === 'head') throw err;
          baseError = err; // the head keeps being measured; the base decides nothing from now on
        }
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const head = pool(heads);
  const base = bases.length === ROUNDS ? pool(bases) : null;
  head.meta.tested_ref = process.env.HOOK_LATENCY_REF || head.meta.tested_ref;
  head.meta.compared_with = base ? 'base commit in the same job' : 'stored baseline (the base commit could not be measured)';
  head.meta.base_sha = git(BASE_ROOT, ['rev-parse', 'HEAD']);
  head.meta.base_cpu = base ? base.meta.cpu : null;
  head.meta.rounds = ROUNDS;
  head.meta.runs_per_round = RUNS;
  head.meta.limit = '+' + PCT * 100 + ' % and +' + MS + ' ms at the p50, +' + P95_PCT * 100 + ' % and +' + P95_MS + ' ms at the p95, +' + MEDIAN_PCT * 100 + ' % for the median of all cases';
  if (base) {
    head.meta.base_bareNodeP50 = base.meta.bareNodeP50;
    const b = new Map(base.results.map((r) => [r.agent + ' | ' + r.case, r]));
    for (const r of head.results) { const o = b.get(r.agent + ' | ' + r.case); if (o) { r.base_p50 = o.p50; r.base_p95 = o.p95; } }
  }

  const m = head.meta;
  console.log('Hook latency against the base commit in the same job (ms), ' + m.platform + ', ' + m.cpu + ', Node ' + m.node);
  console.log('head ' + m.tested_sha + (m.tested_ref ? ' (' + m.tested_ref + ')' : '') + ', base ' + m.base_sha + '; ' + ROUNDS + ' interleaved rounds of ' + RUNS + ' runs; bare node p50 ' + m.bareNodeP50 + ' ms' + (base ? ' (base ' + m.base_bareNodeP50 + ' ms)' : ''));
  console.log('| agent | case | head p50 | base p50 | change | head p95 |\n|---|---|---|---|---|---|');
  for (const r of head.results) {
    const ch = r.base_p50 ? ((r.p50 - r.base_p50) / r.base_p50 * 100).toFixed(1) + ' %' : 'n/a';
    console.log('| ' + r.agent + ' | ' + r.case + ' | ' + r.p50 + ' | ' + (r.base_p50 === undefined ? 'n/a' : r.base_p50) + ' | ' + ch + ' | ' + r.p95 + ' |');
  }
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(head, null, 2) + '\n');

  console.log('');
  let code;
  if (base) {
    console.log('Decision: head against base (limit ' + m.limit + ')');
    code = gate.compareSameJob(head, base, console.log, PCT, MS, P95_PCT, P95_MS, MEDIAN_PCT);
  } else {
    console.log('::warning::The base commit could not be measured (' + (baseError && baseError.message ? baseError.message.split('\n')[0] : 'unknown') + '); the stored baseline decides this run.');
  }
  if (fs.existsSync(BASELINE)) {
    console.log('\n' + (base ? 'Information only: stored baseline (measured on other runners, does not decide)' : 'Decision: stored baseline'));
    const c = gate.compare(head, JSON.parse(fs.readFileSync(BASELINE, 'utf8')), 0.2, base ? (l) => console.log("info: " + l) : console.log);
    if (!base) code = c;
  } else if (!base) {
    console.log('::error::no base measurement and no stored baseline');
    code = 1;
  }
  process.exitCode = code;
}

main();
