'use strict';

// lib/stats.js with more than 30 processes recording at the same moment. The file must stay valid
// JSON and no temporary file may be left behind. Losing no increment is the goal but not the case
// yet: recording is a read-modify-write without a lock, so that check is marked todo.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const POSIX = process.platform !== 'win32';
const SKIP = POSIX ? false : 'needs blocking pipes';
const lib = path.join(__dirname, '..', 'lib', 'stats.js');
const COUNT = 34;

// Says "ready", blocks until the parent sends a line, then records once.
const CHILD = `
const fs = require('fs');
const s = require(${JSON.stringify(lib)});
process.stdout.write('ready\\n');
const b = Buffer.alloc(1);
for (;;) {
  let n;
  try { n = fs.readSync(0, b, 0, 1, null); } catch (e) { if (e.code === 'EAGAIN') continue; throw e; }
  if (n === 0 || b[0] === 10) break;
}
s.record({ layer: 'shield', agent: 'test-agent', checked: 1, blocked: 1 });
`;

async function round(home) {
  const env = { ...process.env, ZN_HOME: home, HOME: home, USERPROFILE: home };
  delete env.ZN_STATS;
  const kids = [];
  for (let i = 0; i < COUNT; i++) {
    const p = spawn(process.execPath, ['-e', CHILD], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    const ready = new Promise((resolve) => p.stdout.once('data', resolve));
    const closed = new Promise((resolve) => p.on('close', resolve));
    kids.push({ p, ready, closed });
  }
  await Promise.all(kids.map((k) => k.ready));
  for (const k of kids) k.p.stdin.write('go\n');
  return Promise.all(kids.map((k) => k.closed));
}

function checkedTotal(home) {
  const data = JSON.parse(fs.readFileSync(path.join(home, 'stats.json'), 'utf8'));
  let checked = 0;
  for (const day of Object.values(data.days)) for (const c of Object.values(day)) checked += c.checked;
  return checked;
}

function tmpHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-stats-stress-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test('34 processes recording at once leave a valid stats file and no temporary files', { skip: SKIP, timeout: 120000 }, async (t) => {
  const home = tmpHome(t);
  assert.deepEqual(await round(home), new Array(COUNT).fill(0));
  const checked = checkedTotal(home);
  assert.ok(checked >= 1 && checked <= COUNT, `no count is invented (${checked})`);
  assert.deepEqual(fs.readdirSync(home), ['stats.json']);
});

test('34 processes recording at once lose no increment', {
  skip: SKIP,
  timeout: 120000,
  todo: 'known gap: stats.json is updated by read-modify-write without a lock, so concurrent writers lose increments (tracked as B-9816)',
}, async (t) => {
  const home = tmpHome(t);
  await round(home);
  assert.equal(checkedTotal(home), COUNT);
});
