'use strict';
// The latency gate of the leak bench: normal timings pass, a slow runner is allowed its slowness,
// and a slowdown inside the measured function still fails on that same runner.
const test = require('node:test');
const assert = require('node:assert/strict');
const bench = require('./leak_bench');

const REF = bench.LATENCY_REF_CALIBRATION_MS;
const NO_OVERREDACTION = { present: true, known_ok: { errors: 0, redacted_cases: 0 }, scan_errors: 0, exact_altered_files: 0, altered_rate: 0 };

function report(p50_64, p95_64, calibrationMs) {
  return {
    leaks: { errors: 0, leaked: 0 },
    overredaction: NO_OVERREDACTION,
    latency: {
      speed_scale: bench.speedScale(calibrationMs),
      samples: {
        '256B': { p50_ms: 0.02, p95_ms: 0.03 },
        '4KB': { p50_ms: 0.2, p95_ms: 0.3 },
        '64KB': { p50_ms: p50_64, p95_ms: p95_64 },
      },
    },
  };
}
const gate = (r) => bench.evaluateGate(r, bench.DEFAULT_THRESHOLDS, {});
const metrics = (r) => gate(r).failures.map((f) => f.metric);

test('normal timings on a reference-speed runner pass', () => {
  assert.deepEqual(metrics(report(3.1, 3.5, REF)), []);
});

test('the macOS values that failed the release (p50 6.06 ms) fail on a fast runner but pass when the runner is that slow', () => {
  assert.deepEqual(metrics(report(6.06, 8, REF)), ['latency:64KB:p50']);
  // The same machine was about twice as slow on everything: calibration 2x the reference.
  assert.deepEqual(metrics(report(6.06, 8, REF * 2)), []);
});

test('a runner twice as slow everywhere, reference included, passes', () => {
  assert.deepEqual(metrics(report(3.1 * 2, 3.5 * 2, REF * 2)), []);
});

test('a real regression fails on that same slow runner', () => {
  // Calibration says 2x slow (limit 10 ms), the engine is 4x slower than normal: 12.4 ms.
  assert.deepEqual(metrics(report(3.1 * 4, 3.5 * 4, REF * 2)), ['latency:64KB:p50']);
});

test('the slowness allowance has a ceiling', () => {
  assert.equal(bench.speedScale(REF * 100), bench.LATENCY_MAX_SCALE);
  assert.equal(bench.speedScale(REF / 10), 1, 'a fast runner is not held to tighter limits');
  const huge = report(5 * bench.LATENCY_MAX_SCALE + 1, 3, REF * 100);
  assert.deepEqual(metrics(huge), ['latency:64KB:p50']);
  const forged = report(5 * bench.LATENCY_MAX_SCALE + 1, 3, REF);
  forged.latency.speed_scale = 1000;
  assert.deepEqual(metrics(forged), ['latency:64KB:p50'], 'a report cannot raise the ceiling');
});

test('a missing or invalid scale means no allowance', () => {
  const r = report(6.06, 8, REF);
  delete r.latency.speed_scale;
  assert.deepEqual(metrics(r), ['latency:64KB:p50']);
  r.latency.speed_scale = 'x';
  assert.deepEqual(metrics(r), ['latency:64KB:p50']);
});

test('the scale only applies to the 64 KB limits', () => {
  const r = report(3.1, 3.5, REF * 2);
  r.latency.samples['4KB'] = { p50_ms: 1.5, p95_ms: 3.5 };
  r.latency.samples['256B'] = { p50_ms: 0.8, p95_ms: 3 };
  assert.deepEqual(metrics(r).sort(), ['latency:256B:p50', 'latency:256B:p95', 'latency:4KB:p50', 'latency:4KB:p95']);
});

test('the scale cap is 2x and a runner at reference speed or faster gets scale 1', () => {
  assert.equal(bench.LATENCY_MAX_SCALE, 2);
  assert.equal(bench.speedScale(REF * 10), 2);
  assert.equal(bench.speedScale(REF), 1);
  assert.equal(bench.speedScale(REF * 0.5), 1);
  // The slowest macOS run seen (p50 6.06, p95 12.0) needs about 1.2x: the cap covers it.
  assert.deepEqual(metrics(report(6.06, 12.0, REF * 1.3)), []);
  // Past the cap the allowance stops: 3x slower engine on a very slow runner still fails.
  assert.deepEqual(metrics(report(5 * 3, 3.5, REF * 5)), ['latency:64KB:p50']);
});

test('a 3x engine slowdown on a reference-speed runner fails', () => {
  assert.deepEqual(metrics(report(3.1 * 3, 3.5 * 3, REF)), ['latency:64KB:p50', 'latency:64KB:p95']);
});

test('calibration is the minimum of the runs: one slow run does not raise the scale', async () => {
  for (const seq of [[3, 1, 1, 1], [1, 3, 1, 1], [1, 1, 3, 3], [1, 1, 1, 3]]) {
    const runs = seq.map((m) => REF * m);
    let i = 0;
    const lat = await bench.runLatency(fakeEngine(1), {}, '/nonexistent-corpus', true, { calibrate: () => runs[i++ % runs.length] });
    assert.equal(lat.calibration_ms, REF, seq.join(','));
    assert.equal(lat.speed_scale, 1);
  }
  // A runner that is slow in every run does get the scale.
  const slow = await bench.runLatency(fakeEngine(1), {}, '/nonexistent-corpus', true, { calibrate: () => REF * 1.5 });
  assert.equal(slow.speed_scale, 1.5);
});

// End to end through runLatency with a fake engine whose cost per call is a fixed busy wait.
function spin(ms) {
  const end = process.hrtime.bigint() + BigInt(Math.round(ms * 1e6));
  while (process.hrtime.bigint() < end);
}
function fakeEngine(ms64k) {
  return {
    tokenize(text) {
      spin((ms64k * text.length) / 65536); // the delay lives only in the measured function
      return { text, replaced: [] };
    },
  };
}
const vault = {};
async function runGate(ms64k, runnerFactor) {
  // The runner's slowness multiplies both the engine and the calibration.
  const engine = fakeEngine(ms64k * runnerFactor);
  const lat = await bench.runLatency(engine, vault, '/nonexistent-corpus', true, { calibrate: () => REF * runnerFactor });
  const r = { leaks: { errors: 0, leaked: 0 }, overredaction: NO_OVERREDACTION, latency: lat };
  return gate(r).failures.map((f) => f.metric);
}

test('end to end: normal engine passes, 2x slow runner passes, injected delay fails on the same runner', async () => {
  assert.deepEqual(await runGate(3, 1), []);
  assert.deepEqual(await runGate(3, 2), []);
  // The engine gets 12 ms slower per 64 KB call than a normal 3 ms one; the runner is 2x slow.
  const failures = await runGate(3 + 12, 2);
  assert.ok(failures.includes('latency:64KB:p50'), failures.join(','));
});

test('end to end: one noisy pass does not decide the gate (median of passes)', async () => {
  let calls64k = 0;
  const engine = {
    tokenize(text) {
      if (text.length === 65536) {
        calls64k++;
        // quick mode: 10 warm-up calls, then 12 timed calls per pass; the first pass is the slow one.
        spin(calls64k > 10 && calls64k <= 22 ? 30 : 3);
      }
      return { text, replaced: [] };
    },
  };
  const lat = await bench.runLatency(engine, vault, '/nonexistent-corpus', true, { calibrate: () => REF });
  const slowPass = lat.samples['64KB'].pass_p50_ms.filter((v) => v > 20).length;
  assert.ok(slowPass <= 1);
  assert.ok(lat.samples['64KB'].p50_ms < 5, 'median ' + lat.samples['64KB'].p50_ms);
});

test('calibrate() is deterministic work: finite, positive and independent of the engine', () => {
  const ms = bench.calibrate('const token = "abc123def456ghi789jkl";\nfoo();\n'.repeat(2000));
  assert.ok(Number.isFinite(ms) && ms > 0);
});
