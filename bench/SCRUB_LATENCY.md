# Scrubber engine latency

In-process `tokenize()` with every layer (exact values, patterns, PII), an in-memory vault and real code as input (files from the benign corpus). Reproduce with:

```bash
node bench/scrub_latency.js
```

"Dense" inputs carry a fake secret or PII value about every 1 KB. All values are fake (`packages/zn-gate/test/fixtures/fake_secrets.js`).

## Measured on 2026-10-11

### AMD Ryzen 7 9700X (16 threads), Windows 11, Node 24.12

| Size | benign p50 / p95 / p99 | dense p50 / p95 / p99 |
|---|---|---|
| 256 B | 0.005 / 0.013 / 0.023 ms | 0.004 / 0.006 / 0.020 ms |
| 4 KB | 0.031 / 0.055 / 0.103 ms | 0.048 / 0.074 / 0.115 ms |
| 64 KB | 0.494 / 0.531 / 0.604 ms | 1.035 / 1.275 / 1.546 ms |

Cold process (load the engine and tokenize 4 KB once): p50 49.3 ms, against 37.2 ms for a bare `node -e 0`.

### Intel Xeon Platinum 8259CL (2 vCPU, AWS), Linux, Node 24.21, load average 1.2

| Size | benign p50 / p95 / p99 | dense p50 / p95 / p99 |
|---|---|---|
| 256 B | 0.024 / 0.069 / 0.158 ms | 0.022 / 0.040 / 0.094 ms |
| 4 KB | 0.118 / 0.249 / 0.382 ms | 0.189 / 0.418 / 0.658 ms |
| 64 KB | 1.555 / 2.465 / 4.071 ms | 3.408 / 4.886 / 5.225 ms |

Cold process: p50 69.5 ms, against 45.0 ms for a bare `node -e 0`.

### GitHub-hosted runners (leak bench, benign corpus payload)

| Runner | 256 B p50 / p95 | 4 KB p50 / p95 | 64 KB p50 / p95 |
|---|---|---|---|
| ubuntu-latest, Node 20 | 0.008 / 0.009 ms | 0.085 / 0.099 ms | 1.495 / 1.591 ms |
| ubuntu-latest, Node 24 | 0.006 / 0.010 ms | 0.069 / 0.081 ms | 1.129 / 1.160 ms |
| macos-latest, Node 20 | 0.004 / 0.005 ms | 0.056 / 0.067 ms | 0.944 / 1.082 ms |
| macos-latest, Node 24 | 0.004 / 0.006 ms | 0.058 / 0.078 ms | 0.881 / 1.086 ms |

## Gate in the leak bench

| Size | p50 limit | p95 limit |
|---|---|---|
| 256 B | 0.5 ms | 2 ms |
| 4 KB | 1 ms | 3 ms |
| 64 KB | 5 ms | 10 ms |

The limits leave about 3x headroom over the slowest machine measured. A whole hook process also pays Node startup, which dominates: tens of milliseconds against one or two for the engine.

Two things keep the gate steady on slow shared runners without loosening it for a real slowdown:

- Every size is measured in three passes and the gate uses the median p50 and p95 of the passes, so one noisy stretch cannot fail a run alone.
- The 64 KB limits (the only ones that ever failed on a slow runner) are multiplied by how much slower than a reference the runner is. The bench times a fixed piece of work that does not call the engine (regex scans over the same payload) before each 64 KB pass and once after the last, and keeps the smallest of those runs, because noise only makes a run slower. The reference is 4.5 ms, the lowest calibration measured on the Linux machine the limits come from. The scale is that time divided by 4.5, never below 1 and never above 2. A runner at the reference speed or faster gets exactly the fixed limits above; the 256 B and 4 KB limits are never scaled. The scale and the calibration are in the JSON report (`latency.speed_scale`, `latency.calibration_ms`).

How the two relate: the 3x headroom is measured against the slowest machine we had, and it is what the fixed limits allow on a runner like that. The scale is not a second 3x on top for every runner: it is 1 on a fast runner, so a 3x slowdown of the engine fails there, and it only reaches 2 on a runner that is itself 2x slower than the reference, where the limits stretch to 10 ms (p50) and 20 ms (p95) for 64 KB. The cap of 2 comes from the slowest macOS runs seen in the CI logs of the previous gate: 64 KB p50 6.06 ms and p95 12.0 ms against limits of 5 and 10, a need of about 1.2x. A slowdown inside the engine does not move the calibration, so it fails at the normal limits on any runner.

`node --test bench/leak_bench_gate.test.js` covers the gate: normal timings, a runner twice as slow, the scale cap, a scale of 1 on fast runners, a single noisy calibration run, and a delay injected only inside the measured function.
