'use strict';
// lib/stats.js updates from many processes at the same moment: every increment must be kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const lib = path.join(__dirname, '..', 'lib', 'stats.js');
const stats = require(lib);
const PROCESSES = 30;
const BLOCKED = 15;

const child = (go, blocked) => `
  const s = require(${JSON.stringify(lib)});
  const wait = () => {
    if (Date.now() < ${go}) return setImmediate(wait);
    s.record({ layer: 'hook', agent: 'claude-code', checked: 1, blocked: ${blocked} }, { file: process.env.STATS_FILE });
  };
  wait();
`;

function runChild(go, blocked, env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['-e', child(go, blocked)], { env, stdio: 'ignore' });
    const killer = setTimeout(() => p.kill('SIGKILL'), 30000);
    p.on('close', (code) => { clearTimeout(killer); resolve(code); });
  });
}

function tempHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-stats-lock-'));
  return { home, file: path.join(home, 'stats.json') };
}

test('30 processes recording at the same moment keep every increment', { timeout: 120000 }, async () => {
  const { home, file } = tempHome();
  try {
    const env = { ...process.env, ZN_HOME: home, HOME: home, USERPROFILE: home, STATS_FILE: file };
    delete env.ZN_STATS;
    for (let round = 0; round < 3; round++) {
      fs.rmSync(file, { force: true });
      const go = Date.now() + 1500;
      const codes = await Promise.all(
        Array.from({ length: PROCESSES }, (_, i) => runChild(go, i < BLOCKED ? 1 : 0, env)),
      );
      assert.deepEqual(codes, Array(PROCESSES).fill(0), `round ${round}: exit codes`);
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const day = data.days[stats.today()];
      assert.ok(day, `round ${round}: today is stored`);
      const c = day['hook:claude-code'];
      assert.equal(c.checked, PROCESSES, `round ${round}: checked`);
      assert.equal(c.blocked, BLOCKED, `round ${round}: blocked`);
      assert.deepEqual(fs.readdirSync(home).sort(), ['stats.json'], `round ${round}: no lock left behind`);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a lock left by a dead process is broken and the update is kept', { timeout: 20000 }, () => {
  const { home, file } = tempHome();
  try {
    const lock = `${file}.lock`;
    fs.writeFileSync(lock, '999999:deadbeefdeadbeef');
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(lock, old, old);
    stats.record({ layer: 'hook', agent: 'claude-code', checked: 1, blocked: 1 }, { file });
    const c = stats.load(file).days[stats.today()]['hook:claude-code'];
    assert.equal(c.checked, 1);
    assert.equal(c.blocked, 1);
    assert.equal(fs.existsSync(lock), false, 'the stale lock is removed');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a fresh lock held by someone else skips the update quickly and is left alone', { timeout: 20000 }, () => {
  const { home, file } = tempHome();
  try {
    const lock = `${file}.lock`;
    fs.writeFileSync(lock, '999999:cafecafecafecafe');
    const started = Date.now();
    stats.record({ layer: 'hook', agent: 'claude-code', checked: 1 }, { file });
    stats.recordEvent('stop-review', { file });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 3000, `returned in ${elapsed} ms`);
    assert.equal(fs.readFileSync(lock, 'utf8'), '999999:cafecafecafecafe', 'the lock is not taken over');
    assert.equal(fs.existsSync(file), false, 'nothing was written');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
