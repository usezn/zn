'use strict';
// The shared atomic writer (lib/atomic-file.js) and the writers that use it: stale temp sweep, 0600 temps, fsync before the
// rename, atomic backups, the vault prune marker. Only temporary homes and invented values.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-atomic-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const lib = path.join(__dirname, '..', 'lib');
const atomic = require(path.join(lib, 'atomic-file.js'));

function fresh(name) {
  const d = path.join(home, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function old(file, ageS = 120) {
  const t = new Date(Date.now() - ageS * 1000);
  fs.utimesSync(file, t, t);
}

test('writeFileAtomic writes the data with the mode and leaves no temp file', () => {
  const d = fresh('basic');
  const f = path.join(d, 'config.json');
  atomic.writeFileAtomic(f, 'one\n', 0o600);
  atomic.writeFileAtomic(f, 'two\n', 0o600);
  assert.equal(fs.readFileSync(f, 'utf8'), 'two\n');
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(d), ['config.json']);
});

test('sweep removes only stale temps of the same file, in every writer naming', () => {
  const d = fresh('sweep');
  const f = path.join(d, 'config.json');
  const stale = [
    '.config.json.123.0123456789abcdef.zn-tmp',
    'config.json.123.tmp',
    'config.json.123.abcdef01.tmp',
    'config.json.123.1700000000000.tmp',
    '.config.json.zn-tmp.123.1700000000000',
  ];
  const keep = [
    'config.json.keep',                              // not a temp name
    'other.json.123.tmp',                            // another file's temp
    '.config.json.zn-tmp.notpid.1',                  // wrong shape
    'config.json.bak-zn-20261128T000000',            // a backup
  ];
  for (const n of [...stale, ...keep]) { fs.writeFileSync(path.join(d, n), 'x'); old(path.join(d, n)); }
  const fresh1 = '.config.json.999.00ff00ff00ff00ff.zn-tmp'; // a live writer's temp: newer than 60 s
  fs.writeFileSync(path.join(d, fresh1), 'x');
  fs.symlinkSync(path.join(d, keep[0]), path.join(d, 'config.json.77.tmp'));
  atomic.writeFileAtomic(f, '{}\n');
  const left = fs.readdirSync(d).sort();
  for (const n of stale) assert.ok(!left.includes(n), n + ' should be gone');
  for (const n of keep) assert.ok(left.includes(n), n + ' should stay');
  assert.ok(left.includes(fresh1), 'a recent temp stays');
  assert.ok(left.includes('config.json.77.tmp'), 'a link is never followed or removed');
});

test('a killed write leaves a 0600 temp, the target stays valid, and the next write sweeps it', { skip: process.platform === 'win32' }, () => {
  const d = fresh('kill');
  const f = path.join(d, 'config.json');
  fs.writeFileSync(f, '{"old":true}\n');
  const code = `
    const fs = require('fs'); const r = fs.renameSync;
    fs.renameSync = () => process.kill(process.pid, 'SIGKILL');
    require(${JSON.stringify(path.join(lib, 'atomic-file.js'))}).writeFileAtomic(${JSON.stringify(f)}, '{"secret":"ZNFAKE_SECRET_X"}\\n', 0o600);
  `;
  const r = spawnSync(process.execPath, ['-e', code], { env: { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: home } });
  assert.equal(r.signal, 'SIGKILL');
  assert.equal(fs.readFileSync(f, 'utf8'), '{"old":true}\n');
  const tmps = fs.readdirSync(d).filter((n) => n.endsWith('.zn-tmp'));
  assert.equal(tmps.length, 1);
  assert.equal(fs.statSync(path.join(d, tmps[0])).mode & 0o777, 0o600);
  old(path.join(d, tmps[0]));
  atomic.writeFileAtomic(f, '{"new":true}\n');
  assert.deepEqual(fs.readdirSync(d), ['config.json']);
});

test('the data is flushed before the rename, the folder after it', { skip: process.platform === 'win32' }, () => {
  const d = fresh('fsync');
  const f = path.join(d, 'settings.json');
  const order = [];
  const real = { fsync: fs.fsyncSync, rename: fs.renameSync };
  fs.fsyncSync = (fd) => { order.push('fsync'); return real.fsync(fd); };
  fs.renameSync = (a, b) => { order.push('rename'); return real.rename(a, b); };
  try { atomic.writeFileAtomic(f, 'x'); } finally { fs.fsyncSync = real.fsync; fs.renameSync = real.rename; }
  assert.deepEqual(order, ['fsync', 'rename', 'fsync']);
  order.length = 0;
  fs.fsyncSync = (fd) => { order.push('fsync'); return real.fsync(fd); };
  fs.renameSync = (a, b) => { order.push('rename'); return real.rename(a, b); };
  try { atomic.writeFileAtomic(f, 'y', 0o600, { dirSync: false }); } finally { fs.fsyncSync = real.fsync; fs.renameSync = real.rename; }
  assert.deepEqual(order, ['fsync', 'rename']);
});

test('broker writeFileAtomic flushes the temp file before the rename and the folder after it', { skip: process.platform === 'win32' }, () => {
  const { writeFileAtomic } = require(path.join(lib, 'broker', 'files.js'));
  const d = fresh('broker-fsync');
  const f = path.join(d, 'settings.json');
  const order = [];
  const real = { fsync: fs.fsyncSync, rename: fs.renameSync };
  fs.fsyncSync = (fd) => { order.push('fsync'); return real.fsync(fd); };
  fs.renameSync = (a, b) => { order.push('rename'); return real.rename(a, b); };
  try { writeFileAtomic(f, '{}\n', 0o600); } finally { fs.fsyncSync = real.fsync; fs.renameSync = real.rename; }
  assert.deepEqual(order, ['fsync', 'rename', 'fsync']);
  assert.deepEqual(fs.readdirSync(d), ['settings.json']);
});

test('copyFileAtomic copies the content and the mode, and a kill never leaves a cut backup', { skip: process.platform === 'win32' }, () => {
  const d = fresh('copy');
  const src = path.join(d, 'settings.json');
  fs.writeFileSync(src, '{"env":{"TOKEN":"ZNFAKE_TOKEN"}}\n', { mode: 0o600 });
  const dest = src + '.bak-zn-20261128T000000';
  atomic.copyFileAtomic(src, dest);
  assert.equal(fs.readFileSync(dest, 'utf8'), fs.readFileSync(src, 'utf8'));
  assert.equal(fs.statSync(dest).mode & 0o777, 0o600);
  const dest2 = src + '.bak-zn-20261128T000001';
  const code = `
    const fs = require('fs');
    fs.renameSync = () => process.kill(process.pid, 'SIGKILL');
    require(${JSON.stringify(path.join(lib, 'atomic-file.js'))}).copyFileAtomic(${JSON.stringify(src)}, ${JSON.stringify(dest2)});
  `;
  const r = spawnSync(process.execPath, ['-e', code], { env: { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: home } });
  assert.equal(r.signal, 'SIGKILL');
  assert.ok(!fs.existsSync(dest2), 'no backup under its final name unless it is complete');
});

test('config, pins and stats writers sweep their own stale temps (0600 results)', () => {
  const env = { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: path.join(home, 'znhome') };
  delete env.ZN_STATS;
  const zh = env.ZN_HOME;
  fs.mkdirSync(zh, { recursive: true });
  fs.writeFileSync(path.join(zh, 'config.json'), JSON.stringify({ cloud: { store: 'vault' }, keep: 1 }));
  const leftovers = ['config.json.4242.tmp', 'stats.json.4242.1700000000000.tmp'];
  for (const n of leftovers) { fs.writeFileSync(path.join(zh, n), 'ZNFAKE_SECRET_Y'); old(path.join(zh, n)); }
  const code = `
    require(${JSON.stringify(path.join(lib, 'cloud-key.js'))}).forgetMarker();
    require(${JSON.stringify(path.join(lib, 'stats.js'))}).recordEvent('x');
  `;
  const r = spawnSync(process.execPath, ['-e', code], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const left = fs.readdirSync(zh);
  for (const n of leftovers) assert.ok(!left.includes(n), n);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(zh, 'config.json'), 'utf8')), { keep: 1 });
});

for (const [label, content] of [['empty', ''], ['garbage', 'not a number'], ['zero', '0']]) {
  test(`a ${label} .last-prune counts as no marker: no clock warning, pruning goes on and the marker is rewritten`, () => {
    const store = require(path.join(lib, 'vault', 'store.js'));
    const h = fresh('prune-' + label);
    const p = store.ensureLayout({ home: h });
    const map = store.projectFile('/work/old', { home: h });
    fs.writeFileSync(map, 'x');
    const past = new Date(Date.now() - 40 * 86400000);
    fs.utimesSync(map, past, past);
    fs.mkdirSync(p.runDir, { recursive: true });
    fs.writeFileSync(path.join(p.runDir, '.last-prune'), content);
    const writes = [];
    const real = process.stderr.write;
    process.stderr.write = (...a) => { writes.push(String(a[0])); return true; };
    let removed;
    try { removed = store.pruneStale({ home: h }); } finally { process.stderr.write = real; }
    assert.equal(removed, 1);
    assert.ok(!writes.some((w) => w.includes('clock looks wrong')), writes.join(''));
    assert.ok(/^\d+$/.test(fs.readFileSync(path.join(p.runDir, '.last-prune'), 'utf8')));
    assert.deepEqual(fs.readdirSync(p.runDir).filter((n) => n.endsWith('.zn-tmp')), []);
  });
}

test('a killed marker write never leaves an empty .last-prune (the old marker survives)', { skip: process.platform === 'win32' }, () => {
  const h = fresh('prune-kill');
  const run = path.join(h, 'run');
  fs.mkdirSync(run, { recursive: true });
  const marker = path.join(run, '.last-prune');
  fs.writeFileSync(marker, '1700000000000');
  const code = `
    const fs = require('fs');
    fs.renameSync = () => process.kill(process.pid, 'SIGKILL');
    require(${JSON.stringify(path.join(lib, 'atomic-file.js'))}).writeFileAtomic(${JSON.stringify(marker)}, String(Date.now()), 0o600);
  `;
  const r = spawnSync(process.execPath, ['-e', code], { env: { ...process.env, HOME: h, USERPROFILE: h, ZN_HOME: h } });
  assert.equal(r.signal, 'SIGKILL');
  assert.equal(fs.readFileSync(marker, 'utf8'), '1700000000000');
});
