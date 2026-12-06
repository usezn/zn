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
  // On Node 18 performance.now is a read-only property of the prototype, so a plain assignment throws. Defining
  // it on the object works on every version; the end of the test removes it (or puts back an own property).
  const ownPerf = Object.getOwnPropertyDescriptor(performance, 'now');
  function setMono(fn) {
    Object.defineProperty(performance, 'now', { value: fn, configurable: true, writable: true, enumerable: false });
  }
  t.after(() => {
    Date.now = realDate;
    if (ownPerf) Object.defineProperty(performance, 'now', ownPerf);
    else delete performance.now;
  });
  return {
    wall: realDate(),
    wallAt(ms) { Date.now = () => ms; },
    monoAt(ms) { setMono(() => ms); },
    monoFn(fn) { setMono(fn); },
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
  c.monoFn(() => (m += 1));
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

// A budget deadline is built from the monotonic clock. Each call to performance.now advances it by 1 ms, so a tiny
// budget runs out inside the glob walk whatever the machine speed. If the deadline came from Date.now (an epoch
// value near 1.7e12) the small monotonic value would never pass it and the budget would be silently off.
function treeWithInstructionGlob(t) {
  const dir = tempDir(t, 'zn-clock-glob-');
  fs.mkdirSync(path.join(dir, 'docs'));
  for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(dir, 'docs', `n${i}.md`), 'Plain notes.\n');
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ instructions: ['docs/*.md'] }));
  return dir;
}

test('audit glob budget: control, a generous budget follows the whole instructions glob', (t) => {
  tickingClock(t);
  const dir = treeWithInstructionGlob(t);
  const res = audit({ root: dir, agents: ['all'], env: {}, timeBudgetMs: 100000 });
  assert.ok(!res.findings.some((f) => /lists more instruction files/.test(f.detail)));
  assert.ok(!res.findings.some((f) => /time budget/.test(f.detail)));
});

test('audit glob budget: the glob walk stops when the monotonic clock passes the deadline', (t) => {
  const c = tickingClock(t);
  const dir = treeWithInstructionGlob(t);
  c.wallAt(c.wall - HOUR);
  const res = audit({ root: dir, agents: ['all'], env: {}, timeBudgetMs: 5 });
  assert.ok(res.findings.some((f) => /lists more instruction files/.test(f.detail)), 'the glob reports it was cut by the time budget');
});

// Every way a vault entry is built stamps it on the clock isFresh() reads: right after creation a second prepare()
// is served from the cache instead of asking the vault again. A stamp from Date.now would never be fresh.
function countingVault(kind) {
  const calls = { n: 0 };
  const count = () => { calls.n++; };
  const vault = {
    calls,
    async exactValues() { count(); return [{ name: 'EXAMPLE_TOKEN', value: 'FAKE-VAULT-VALUE-0001' }]; },
    async maskInfo() {
      count();
      if (kind === 'legacy') throw Object.assign(new Error('unknown operation'), { code: 'ZN_POLICY_DENIED' });
      if (kind === 'locked') throw Object.assign(new Error('locked'), { code: 'ZN_LOCKED' });
      return { names: ['EXAMPLE_TOKEN'], longest: 21, count: 1, shortCount: 0 };
    },
    async maskSpans() { return []; },
  };
  return vault;
}

for (const kind of ['legacy', 'resolve-policy answer', 'locked']) {
  test(`vault cache: an entry built on the ${kind} path is fresh right after creation`, async (t) => {
    const c = clocks(t);
    c.monoAt(5000);
    c.wallAt(c.wall);
    const vault = countingVault(kind.split(' ')[0] === 'resolve-policy' ? 'answer' : kind);
    await prepare({ env: {}, exactFiles: false, vault, project: 'p' });
    const after = vault.calls.n;
    assert.ok(after >= 1);
    c.monoAt(5000 + 100);
    c.wallAt(c.wall - HOUR);
    await prepare({ env: {}, exactFiles: false, vault, project: 'p' });
    assert.equal(vault.calls.n, after, 'the second prepare is served from the cache');
    c.monoAt(5000 + 2200);
    await prepare({ env: {}, exactFiles: false, vault, project: 'p' });
    assert.ok(vault.calls.n > after, 'after the TTL the vault is asked again');
  });
}
