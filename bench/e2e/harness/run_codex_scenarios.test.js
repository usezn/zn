'use strict';
// Offline test of the decision logic of run_codex_scenarios.sh: a stub "codex" on disk that records nothing
// (or fails), with the scripted provider and the vault bound to 127.0.0.1 as in a real run. No real agent.
//   node --test bench/e2e/harness/run_codex_scenarios.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, 'run_codex_scenarios.sh');
const hasBash = spawnSync('bash', ['--version']).status === 0;
let port = 18800 + (process.pid % 500) * 4;

function stub(dir, body) {
  const p = path.join(dir, 'codex-stub');
  fs.writeFileSync(p, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex-stub 0.0.0"; exit 0; fi\n' + body + '\n', { mode: 0o755 });
  return p;
}

function runScript(codexBody, scenarios, codexPath) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-scen-'));
  try {
    const bin = codexPath || stub(dir, codexBody);
    const evidence = path.join(dir, 'evidence');
    const r = spawnSync('bash', [SCRIPT, path.join(dir, 'work'), bin].concat(scenarios), {
      encoding: 'utf8',
      timeout: 120000,
      env: Object.assign({}, process.env, { EVIDENCE_DIR: evidence, BASEPORT: String(port) }),
    });
    port += 4;
    const all = {};
    const sums = {};
    for (const s of scenarios) { try { sums[s] = fs.readFileSync(path.join(evidence, s, 'summary.txt'), 'utf8'); } catch (_) { sums[s] = null; } }
    for (const s of scenarios) { try { all[s] = fs.readFileSync(path.join(evidence, s, "checks.txt"), "utf8"); } catch (_) { all[s] = null; } }
    return { status: r.status, out: r.stdout + r.stderr, checks: (s) => all[s], summary: (s) => sums[s] };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// The vault needs the package dependencies (npm ci in packages/zn-gate); without them every run fails before Codex starts.
let hasDeps = true;
try { require.resolve('age-encryption', { paths: [path.join(__dirname, '..', '..', '..', 'packages', 'zn-gate')] }); } catch (_) { hasDeps = false; }
const opts = { skip: (!hasBash && 'bash not available') || (!hasDeps && 'packages/zn-gate dependencies not installed') };

test('a Codex that does nothing (empty logs, exit 0) fails the observation scenario too', opts, () => {
  const r = runScript('exit 0', ['stop-placeholder']);
  assert.strictEqual(r.status, 1, r.out);
  assert.ok(/FAIL the hook log has at least one call/.test(r.checks('stop-placeholder') || ''), r.out);
});

test('a Codex that does nothing fails a scenario with real assertions', opts, () => {
  const r = runScript('exit 0', ['stop-warn']);
  assert.strictEqual(r.status, 1, r.out);
  assert.ok(/FAIL/.test(r.checks('stop-warn') || ''), r.out);
});

test('a Codex that exits non-zero fails', opts, () => {
  const r = runScript('exit 3', ['stop-placeholder']);
  assert.strictEqual(r.status, 1, r.out);
  assert.ok(/FAIL Codex exited with code 0/.test(r.checks('stop-placeholder') || ''), r.out);
});

test('a Codex binary that does not exist fails', opts, () => {
  const r = runScript('', ['stop-placeholder'], path.join(os.tmpdir(), 'no-such-codex-binary'));
  assert.strictEqual(r.status, 1, r.out);
});

test('an unknown scenario name fails', opts, () => {
  const r = runScript('exit 0', ['no-such-scenario']);
  assert.strictEqual(r.status, 1, r.out);
});

test('one failing scenario fails the whole run even if the next one is evaluated', opts, () => {
  const r = runScript('exit 0', ['stop-placeholder', 'stop-warn']);
  assert.strictEqual(r.status, 1, r.out);
  assert.ok(r.checks('stop-warn') !== null, 'the second scenario was still run and checked');
});

test('a failing summary (no provider log) is marked failed with a reason and the next scenario still runs', opts, () => {
  const r = runScript('exit 0', ['stop-placeholder', 'stop-warn']);
  assert.strictEqual(r.status, 1, r.out);
  for (const s of ['stop-placeholder', 'stop-warn']) {
    assert.ok(/SUMMARY FAILED/.test(r.summary(s) || ''), s + ' summary names the failure: ' + r.summary(s));
    assert.ok(/FAIL summarize_openai\.js exited non-zero/.test(r.checks(s) || ''), s + ' checks name the failure');
  }
});
