'use strict';

process.env.ZN_STATS = 'off';

// Evidence export and pack clean up after a killed run (a stale full-size copy of the log in the zn folder, a partial
// .zn-export-*.tmp next to the output) and refuse to start on a disk that is too small, with one plain line.
// The same behaviour and wording as the Python package. Temporary folders and invented values only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const ev = require('../lib/evidence');
const pack = require('../lib/evidence_pack');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const HOUR = 60 * 60 * 1000;

function ledger(t, n = 4) {
  const home = tempDir(t, 'zn-leftovers-');
  const znHome = path.join(home, '.zn');
  fs.mkdirSync(znHome, { recursive: true });
  const file = path.join(znHome, 'evidence.jsonl');
  for (let i = 0; i < n; i++) {
    assert.ok(ev.logEvidence({ phase: 'tool-call', tool_name: `example_tool_${i}`, payload: `payload ${i}`, verdict: 'allow', engine: 'test' }, file, { noStats: true }));
  }
  return { home, znHome, file };
}

function env(l) {
  return { ...process.env, HOME: l.home, USERPROFILE: l.home, ZN_HOME: l.znHome, ZN_STATS: 'off' };
}

function age(p, ms = 2 * HOUR) {
  const t = new Date(Date.now() - ms);
  fs.utimesSync(p, t, t);
}

function leftoverCopy(l, name) {
  const d = path.join(l.znHome, 'tmp', name);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'evidence.jsonl'), 'x'.repeat(1000));
  return d;
}

test('a pack removes stale copies of the log and keeps fresh ones', (t) => {
  const l = ledger(t);
  const stale = leftoverCopy(l, 'pack-stale');
  const fresh = leftoverCopy(l, 'pack-fresh');
  const other = leftoverCopy(l, 'keep-me');
  age(stale);
  age(other);
  const out = path.join(l.home, 'pack');
  const r = spawnSync(process.execPath, [CLI, 'evidence', 'pack', '--out', out], { env: env(l), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(stale));
  assert.ok(fs.existsSync(fresh) && fs.existsSync(other));
});

test('an export removes stale copies and partial exports, and keeps fresh or unrelated files', (t) => {
  const l = ledger(t);
  const stale = leftoverCopy(l, 'pack-stale');
  age(stale);
  const outDir = path.join(l.home, 'out');
  fs.mkdirSync(outDir);
  const partial = path.join(outDir, '.zn-export-123-abcdef.tmp');
  const fresh = path.join(outDir, '.zn-export-running.tmp');
  const unrelated = path.join(outDir, 'notes.tmp');
  for (const f of [partial, fresh, unrelated]) fs.writeFileSync(f, 'partial');
  age(partial);
  age(unrelated);
  const out = path.join(outDir, 'e.jsonl');
  const r = spawnSync(process.execPath, [CLI, 'evidence', '--export', '--output', out], { env: env(l), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(stale) && !fs.existsSync(partial));
  assert.ok(fs.existsSync(fresh) && fs.existsSync(unrelated));
  assert.deepEqual(fs.readFileSync(out), fs.readFileSync(l.file));
});

test('reaping never removes a link, and a missing folder is quiet', { skip: process.platform === 'win32' && 'links' }, (t) => {
  const l = ledger(t);
  const target = path.join(l.home, 'precious');
  fs.writeFileSync(target, 'keep');
  const dir = path.join(l.home, 'out');
  fs.mkdirSync(dir);
  const link = path.join(dir, '.zn-export-link.tmp');
  fs.symlinkSync(target, link);
  assert.equal(pack.reapStaleExportTemps(dir, Date.now() + 5 * HOUR), 0);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
  assert.equal(pack.reapStaleExportTemps(path.join(l.home, 'nope')), 0);
  assert.equal(pack.reapStaleWorkCopies(path.join(l.home, 'nope', 'evidence.jsonl')), 0);
});

test('freeSpaceProblem counts the copy and the output once each, and says it in one line', (t) => {
  const l = ledger(t);
  const size = fs.statSync(l.file).size;
  const asked = [];
  const roomy = (p) => { asked.push(p); return 2 * size + 2 * 1024 * 1024; };
  assert.equal(pack.freeSpaceProblem(l.file, path.join(l.home, 'out'), { workCopy: true, freeSpace: roomy }), null);
  assert.equal(asked.length, 1); // both on one disk: asked once
  const msg = pack.freeSpaceProblem(l.file, path.join(l.home, 'out'), { workCopy: true, what: 'pack', freeSpace: () => size + 100 });
  assert.match(msg, /^Not enough free disk space for the pack: about \d+ MB needed in .+, \d+ MB free\. Free some space or use another folder$/);
  assert.equal(pack.freeSpaceProblem(l.file, path.join(l.home, 'out'), { workCopy: true, freeSpace: () => { throw new Error('no statfs'); } }), null);
  assert.equal(pack.freeSpaceProblem(l.file, path.join(l.home, 'out'), { workCopy: true, freeSpace: () => null }), null);
});

test('a pack is refused on a small disk before anything is written', (t) => {
  const l = ledger(t);
  const out = path.join(l.home, 'pack');
  assert.throws(
    () => ev.writeEvidencePack(out, { freeSpace: () => 10 }, l.file),
    (e) => /^Not enough free disk space for the pack/.test(e.message) && e.packStarted === false,
  );
  assert.ok(!fs.existsSync(out));
  assert.equal(fs.existsSync(path.join(l.znHome, 'tmp')) ? fs.readdirSync(path.join(l.znHome, 'tmp')).length : 0, 0);
});

test('an export on a disk that is too small stops with one line and writes nothing', (t) => {
  const l = ledger(t);
  const outDir = path.join(l.home, 'out');
  fs.mkdirSync(outDir);
  const out = path.join(outDir, 'e.jsonl');
  // A free-space reading far above any real disk cannot be forced from outside, so the check is made with a log
  // bigger than the room: the injectable function is covered above, this checks the wording and the exit code
  // of the command with a statfs that reports no room.
  const preload = path.join(l.home, 'nospace.js');
  fs.writeFileSync(preload, "const fs = require('fs'); fs.statfsSync = () => ({ bavail: 0, bsize: 4096 });\n");
  const r = spawnSync(process.execPath, ['-r', preload, CLI, 'evidence', '--export', '--output', out], { env: env(l), encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /^zn-gate: the export stopped\. Not enough free disk space for the export: .*another folder\. .*e\.jsonl was not written\.\n$/);
  assert.ok(!fs.existsSync(out));
  assert.deepEqual(fs.readdirSync(outDir), []);
});
