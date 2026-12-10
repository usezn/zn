#!/usr/bin/env node
// Fails when the metric table of docs/gateway-operations.md does not match the metrics that src/metrics/mod.rs
// defines: a metric missing from the table, a table row for a metric that no longer exists, or a different type or
// label list. The served name is the name in the source with the namespace in front, joined by "_" (the prometheus
// crate does not remove a prefix that is already there), so a metric built as Opts::new("zn_x").namespace("zn") is
// served as zn_zn_x.
//
//   node .github/scripts/check-docs-gateway-metrics.mjs [src/metrics/mod.rs] [docs/gateway-operations.md]
//
// The table rows have the form: | `name` | type | `label`, `label` or - | ... |
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const TYPES = {
  IntCounter: 'counter', IntCounterVec: 'counter', Gauge: 'gauge', IntGauge: 'gauge',
  Histogram: 'histogram', HistogramVec: 'histogram',
};

/* The metrics defined in the lazy_static block: [{ name, type, labels }] with the name as it is served. */
export function sourceMetrics(src) {
  const out = [];
  const re = /pub static ref [A-Z0-9_]+:\s*(\w+)\s*=((?:(?!pub static ref)[\s\S])*?)\.expect\(/g;
  let m;
  while ((m = re.exec(String(src)))) {
    const type = TYPES[m[1]];
    if (!type) throw new Error(`unknown metric type ${m[1]}`);
    const body = m[2];
    const name = body.match(/::(?:new|with_opts)\(\s*(?:HistogramOpts::new\(\s*|Opts::new\(\s*)?"([a-z0-9_]+)"/);
    if (!name) throw new Error('metric without a name: ' + body.slice(0, 60));
    const ns = body.match(/\.namespace\("([a-z0-9_]+)"\)/);
    const labels = body.match(/&\[([^\]]*)\]/);
    out.push({
      name: ns ? `${ns[1]}_${name[1]}` : name[1],
      type,
      labels: labels ? [...labels[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]).sort() : [],
    });
  }
  return out;
}

/* The rows of the metric table in the page: [{ name, type, labels, line }]. */
export function docMetrics(text) {
  const out = [];
  String(text).split(/\r?\n/).forEach((line, i) => {
    const m = line.match(/^\|\s*`(zn_[a-z0-9_]+)`\s*\|\s*(counter|gauge|histogram)\s*\|\s*([^|]*?)\s*\|/);
    if (!m) return;
    const labels = m[3] === '-' ? [] : [...m[3].matchAll(/`([a-z_]+)`/g)].map((x) => x[1]).sort();
    out.push({ name: m[1], type: m[2], labels, line: i + 1 });
  });
  return out;
}

/* Returns the list of problems (empty when the page and the source agree). */
export function compare(src, doc) {
  const problems = [];
  const s = sourceMetrics(src);
  const d = docMetrics(doc);
  if (s.length === 0) throw new Error('no metric found in the source');
  const byDoc = new Map(d.map((x) => [x.name, x]));
  for (const x of s) {
    const row = byDoc.get(x.name);
    if (!row) { problems.push(`${x.name} is served but has no row in the table`); continue; }
    if (row.type !== x.type) problems.push(`line ${row.line}: ${x.name} is a ${x.type}, the table says ${row.type}`);
    if (row.labels.join(',') !== x.labels.join(',')) {
      problems.push(`line ${row.line}: ${x.name} has labels [${x.labels.join(', ')}], the table says [${row.labels.join(', ')}]`);
    }
  }
  const served = new Set(s.map((x) => x.name));
  for (const row of d) if (!served.has(row.name)) problems.push(`line ${row.line}: ${row.name} is not served by the gateway`);
  return problems;
}

function main(argv) {
  const srcPath = argv[0] || 'src/metrics/mod.rs';
  const docPath = argv[1] || 'docs/gateway-operations.md';
  const problems = compare(fs.readFileSync(srcPath, 'utf8'), fs.readFileSync(docPath, 'utf8'));
  if (problems.length) {
    for (const p of problems) console.error(`${docPath}: ${p}`);
    console.error(`\n${problems.length} problem(s): update the metric table in ${docPath} to match ${srcPath}.`);
    return 1;
  }
  console.log(`gateway metrics OK: ${sourceMetrics(fs.readFileSync(srcPath, 'utf8')).length} metric(s) in ${srcPath}, all in ${docPath}`);
  return 0;
}

// realpath: a symlinked checkout path would otherwise skip main() and exit 0 without checking.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error('check-docs-gateway-metrics: ' + e.message); process.exitCode = 1; }
}
