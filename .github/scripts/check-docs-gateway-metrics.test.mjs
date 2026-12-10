// Tests of check-docs-gateway-metrics.mjs. Run: node --test .github/scripts/check-docs-gateway-metrics.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { compare, docMetrics, sourceMetrics } from './check-docs-gateway-metrics.mjs';

const SRC = `
lazy_static! {
    pub static ref REGISTRY: Registry = Registry::new();

    pub static ref A: IntCounterVec = IntCounterVec::new(
        Opts::new("zn_a_total", "help").namespace("zn"),
        &["tool_name", "status"]
    ).expect("x");
    pub static ref B: IntCounter = IntCounter::new(
        "zn_b_total",
        "help"
    ).expect("x");
    pub static ref C: Histogram = Histogram::with_opts(
        HistogramOpts::new("zn_c_seconds", "help").namespace("zn")
        .buckets(vec![0.1])
    ).expect("x");
}
`;
const DOC = [
  '| Metric | Type | Labels |',
  '|---|---|---|',
  '| `zn_zn_a_total` | counter | `status`, `tool_name` |',
  '| `zn_b_total` | counter | - |',
  '| `zn_zn_c_seconds` | histogram | - |',
].join('\n');

test('the served name keeps a namespace that repeats the prefix', () => {
  assert.deepEqual(sourceMetrics(SRC).map((m) => m.name), ['zn_zn_a_total', 'zn_b_total', 'zn_zn_c_seconds']);
});

test('types and labels are read from the source', () => {
  const [a, b, c] = sourceMetrics(SRC);
  assert.deepEqual([a.type, a.labels], ['counter', ['status', 'tool_name']]);
  assert.deepEqual([b.type, b.labels], ['counter', []]);
  assert.equal(c.type, 'histogram');
});

test('a page that matches passes', () => {
  assert.deepEqual(compare(SRC, DOC), []);
  assert.equal(docMetrics(DOC).length, 3);
});

test('a metric without a row fails', () => {
  assert.match(compare(SRC, DOC.replace(/.*zn_b_total.*\n/, '')).join('\n'), /zn_b_total is served but has no row/);
});

test('a row for a metric that does not exist fails', () => {
  assert.match(compare(SRC, DOC + '\n| `zn_gone_total` | counter | - |').join('\n'), /zn_gone_total is not served/);
});

test('a wrong type or label list fails', () => {
  assert.match(compare(SRC, DOC.replace('| counter | - |', '| gauge | - |')).join('\n'), /is a counter, the table says gauge/);
  assert.match(compare(SRC, DOC.replace('`status`, `tool_name`', '`status`')).join('\n'), /has labels/);
});

test('a source with no metric is an error, not a pass', () => {
  assert.throws(() => compare('// nothing', DOC), /no metric found/);
});
