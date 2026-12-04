'use strict';
// Durations (exact-value cache lifetimes, the custom rules reload gap, the audit time budget) are measured on a
// clock that only moves forward. Each wall-clock test sets Date.now one hour back and advances the monotonic
// clock by the time it needs; the control keeps the wall clock normal.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { tempDir } = require('./helpers/tmp');
const { isFresh } = require('../lib/monotonic');
const { prepare } = require('../lib/scrub/engine');
const rules = require('../lib/rules');
const { audit } = require('../lib/audit');

const HOUR = 60 * 60 * 1000;

// Replaces Date.now and performance.now for one test; both are put back when the test ends.
function clocks(t) {
  const realDate = Date.now;
  const realPerf = performance.now;
  t.after(() => { Date.now = realDate; performance.now = realPerf; });
  return {
    wall: realDate(),
    wallAt(ms) { Date.now = () => ms; },
    monoAt(ms) { performance.now = () => ms; },
  };
}

test('isFresh: a stamp that is in the future is expired, not fresh forever', () => {
  assert.equal(isFresh(100, 2000, 1500), true);
  assert.equal(isFresh(100, 2000, 2100), false);
  assert.equal(isFresh(100, 2000, 50), false);
  assert.equal(isFresh(-Infinity, 5000, 10), false);
});

test('scrub exact cache: control, a normal wall clock sees a changed secret after the TTL', async (t) => {
  const c = clocks(t);
  const env = { EXAMPLE_API_TOKEN: 'FAKE-TOKEN-OLD-0001' };
  c.monoAt(1000);
  c.wallAt(c.wall);
  assert.ok(JSON.stringify((await prepare({ env, exactFiles: false })).exactValues).includes('FAKE-TOKEN-OLD-0001'));
  env.EXAMPLE_API_TOKEN = 'FAKE-TOKEN-NEW-0002';
  c.monoAt(1000 + 2200);
  c.wallAt(c.wall + 2200);
  const seen = JSON.stringify((await prepare({ env, exactFiles: false })).exactValues);
  assert.ok(seen.includes('FAKE-TOKEN-NEW-0002'));
  assert.ok(!seen.includes('FAKE-TOKEN-OLD-0001'));
});

test('scrub exact cache: the wall clock stepped back an hour still lets the new secret through after the TTL', async (t) => {
  const c = clocks(t);
  const env = { EXAMPLE_API_TOKEN: 'FAKE-TOKEN-OLD-0003' };
  c.monoAt(1000);
  c.wallAt(c.wall);
  await prepare({ env, exactFiles: false });
  env.EXAMPLE_API_TOKEN = 'FAKE-TOKEN-NEW-0004';
  c.monoAt(1000 + 2200);
  c.wallAt(c.wall - HOUR);
  const seen = JSON.stringify((await prepare({ env, exactFiles: false })).exactValues);
  assert.ok(seen.includes('FAKE-TOKEN-NEW-0004'), 'new secret value is used after the clock step back');
  assert.ok(!seen.includes('FAKE-TOKEN-OLD-0003'), 'old secret value is no longer used');
});

test('custom rules: control, a fixed config file loads after the reload gap with a normal wall clock', (t) => {
  const c = clocks(t);
  const dir = tempDir(t, 'zn-clock-rules-');
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  process.chdir(dir);
  const file = path.join(dir, 'zn.config.json');
  c.monoAt(1000);
  fs.writeFileSync(file, '{ "bannedPatterns": [');
  assert.ok(rules.loadCustomConfig(true).errors.length > 0);
  fs.writeFileSync(file, '{}');
  c.monoAt(1000 + 5200);
  c.wallAt(c.wall + 5200);
  assert.equal(rules.loadCustomConfig().errors.length, 0);
});

test('custom rules: the wall clock stepped back an hour still reloads the fixed config after the reload gap', (t) => {
  const c = clocks(t);
  const dir = tempDir(t, 'zn-clock-rules-');
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  process.chdir(dir);
  const file = path.join(dir, 'zn.config.json');
  c.monoAt(2000);
  fs.writeFileSync(file, '{ "bannedPatterns": [');
  assert.ok(rules.loadCustomConfig(true).errors.length > 0);
  fs.writeFileSync(file, '{}');
  c.monoAt(2000 + 5200);
  c.wallAt(c.wall - HOUR);
  assert.equal(rules.loadCustomConfig().errors.length, 0, 'fixed config is loaded after the clock step back');
});

// Each call to performance.now advances the clock by 1 ms, so a 1 ms budget runs out after a couple of checks
// whatever the real speed of the machine.
function tickingClock(t) {
  const c = clocks(t);
  let m = 1000;
  performance.now = () => (m += 1);
  return c;
}

function treeWithAgentFiles(t) {
  const dir = tempDir(t, 'zn-clock-audit-');
  for (let i = 0; i < 40; i++) {
    fs.mkdirSync(path.join(dir, `d${i}`));
    fs.writeFileSync(path.join(dir, `d${i}`, 'AGENTS.md'), 'Plain project notes.\n');
  }
  return dir;
}

test('audit time budget: control, the budget stops the run with a normal wall clock', (t) => {
  tickingClock(t);
  const dir = treeWithAgentFiles(t);
  const res = audit({ root: dir, agents: ['all'], env: {}, timeBudgetMs: 1 });
  assert.ok(res.findings.some((f) => /time budget/.test(f.detail)));
});

test('audit time budget: still stops the run when the wall clock is set back during the run', (t) => {
  const c = tickingClock(t);
  const dir = treeWithAgentFiles(t);
  c.wallAt(c.wall - HOUR);
  const res = audit({ root: dir, agents: ['all'], env: {}, timeBudgetMs: 1 });
  assert.ok(res.findings.some((f) => /time budget/.test(f.detail)), 'time budget finding is reported');
});
