'use strict';

// The time budget of a command check counts CPU time, with a wall-clock backstop. A busy machine that does not run
// the hook for seconds must not refuse a legitimate command; a check that burns CPU, or one that hangs without using
// the CPU, must still be refused. The clocks of the budget are replaced to simulate each case; the commands are
// ordinary reads of made-up files.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const policy = require('../lib/hooks/policy');
const { tempDir } = require('./helpers/tmp');

const TOO_SLOW = /too many paths for zn to check in time/;

function project(t) {
  const dir = tempDir(t, 'zn-budgetclock-');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello\n');
  return { cwd: dir, home: dir, env: {} };
}

const REAL_CLOCKS = { wall: policy._budgetClock.wall, cpu: policy._budgetClock.cpu };

// Replaces the budget clocks for one test. Each clock returns its start value on its first read (when the budget is
// made) and start + jump on every later read.
function jumpClocks(t, { wallJump = 0, cpuJump = 0 }) {
  const clock = policy._budgetClock;
  t.after(() => Object.assign(clock, REAL_CLOCKS));
  const fake = (start, jump) => {
    let reads = 0;
    return () => (reads++ === 0 ? start : start + jump);
  };
  clock.wall = fake(1e12, wallJump);
  clock.cpu = fake(1000, cpuJump);
}

const CAT = 'cat a.txt b.txt c.txt d.txt';
// A legitimate command of about 80 KB: a here-document of plain text written to a file.
const BIG = "cat > notes.txt <<'EOF'\n" + 'a plain line of notes for the file\n'.repeat(2300) + 'EOF';

test('the time budget is 3 s of CPU time with a 10 s wall-clock backstop', () => {
  assert.equal(policy.CHECK_BUDGET_MS, 3000);
  assert.equal(policy.CHECK_BUDGET_WALL_MS, 10000);
  assert.ok(policy.CHECK_BUDGET_WALL_MS > policy.CHECK_BUDGET_MS);
  // Below the shortest hook timeout of the supported agents (15 s), so a hang is refused by zn, not let through.
  assert.ok(policy.CHECK_BUDGET_WALL_MS < 15000);
});

test('a busy machine (wall clock past the CPU budget, little CPU used) does not refuse a legitimate command', (t) => {
  const o = project(t);
  assert.ok(BIG.length > 80000 && BIG.length < 100000);
  for (const cmd of [CAT, BIG]) {
    jumpClocks(t, { wallJump: 9000, cpuJump: 10 });
    assert.equal(policy.bashDenial(cmd, o), null, cmd.slice(0, 40));
  }
});

test('a check that spends more than the CPU budget is refused', (t) => {
  const o = project(t);
  for (const cmd of [CAT, BIG]) {
    jumpClocks(t, { wallJump: 0, cpuJump: policy.CHECK_BUDGET_MS + 1 });
    assert.match(policy.bashDenial(cmd, o) || '', TOO_SLOW, cmd.slice(0, 40));
  }
});

test('a check that hangs past the wall-clock backstop is refused even with no CPU used', (t) => {
  const o = project(t);
  for (const cmd of [CAT, BIG]) {
    jumpClocks(t, { wallJump: policy.CHECK_BUDGET_WALL_MS + 1, cpuJump: 0 });
    assert.match(policy.bashDenial(cmd, o) || '', TOO_SLOW, cmd.slice(0, 40));
  }
});

test('with the real clocks a legitimate command passes and a budget past its wall time is refused', (t) => {
  const o = project(t);
  assert.equal(policy.bashDenial(CAT, o), null);
  const late = { ...o, depth: 1, budget: { until: Date.now() - 1000, disk: 100000 } };
  assert.match(policy.bashDenial(CAT, late) || '', TOO_SLOW);
  const cpu = process.cpuUsage();
  const spent = { ...o, depth: 1, budget: { until: Date.now() + 600000, cpuUntil: (cpu.user + cpu.system) / 1000 - 1, disk: 100000 } };
  assert.match(policy.bashDenial(CAT, spent) || '', TOO_SLOW);
});
