'use strict';
// R1129-D1-201/202: the team policy writer sweeps the stale temps of an interrupted write, and the vault audit append
// takes a lock so a second writer fails loudly. Only temporary homes and invented values.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-tmp-lock-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const lib = path.join(__dirname, '..', 'lib');
const policy = require(path.join(lib, 'team', 'policy.js'));
const audit = require(path.join(lib, 'vault', 'audit.js'));

function fresh(name) {
  const d = path.join(home, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function age(file, seconds) {
  const t = new Date(Date.now() - seconds * 1000);
  fs.utimesSync(file, t, t);
}

test('policy writeJson sweeps an orphan temp of its own file and leaves everything else alone', () => {
  const d = fresh('sweep');
  const target = path.join(d, 'org-policy.json');
  const orphan = path.join(d, 'org-policy.json.4242.deadbeef.tmp');
  const live = path.join(d, 'org-policy.json.' + process.pid + '.cafebabe.tmp');
  const otherFile = path.join(d, 'team.json.4242.deadbeef.tmp');
  const foreign = [path.join(d, 'notes.tmp'), path.join(d, 'org-policy.json.bak'), path.join(d, 'org-policy.json.old.tmp')];
  for (const f of [orphan, live, otherFile, ...foreign]) fs.writeFileSync(f, 'x');
  age(orphan, 3600);
  age(otherFile, 3600);
  for (const f of foreign) age(f, 3600);
  // `live` is a fresh temp of a writer in progress: too young to be touched.

  policy.writeJson(target, { v: 1, a: 'invented' });

  assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), { v: 1, a: 'invented' });
  assert.equal(fs.existsSync(orphan), false, 'the old orphan is swept');
  assert.equal(fs.existsSync(live), true, 'a fresh temp of a live writer is kept');
  assert.equal(fs.existsSync(otherFile), true, 'the temp of another file is not this writer\'s');
  for (const f of foreign) assert.equal(fs.existsSync(f), true, path.basename(f) + ' is not ours');
  if (process.platform !== 'win32') assert.equal(fs.statSync(target).mode & 0o777, 0o600);
});

test('audit append: a second writer fails with a clear error and leaves the log untouched', () => {
  const d = fresh('lock-live');
  const file = path.join(d, 'audit.jsonl');
  const key = Buffer.alloc(32, 7);
  audit.append({ secret: 'DB_PASSWORD', mode: 'env', decision: 'allow' }, { file, key });
  const before = fs.readFileSync(file, 'utf8');
  // A live pid that is not ours stands in for the other writer (the parent process of the test run).
  fs.writeFileSync(file + '.lock', String(process.ppid) + '\n');
  assert.throws(() => audit.append({ secret: 'DB_PASSWORD', mode: 'env', decision: 'deny' }, { file, key }),
    /locked by another writer/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(fs.existsSync(file + '.lock'), true, 'a lock that is not ours is never removed on failure');
});

test('audit append: a lock left by a dead pid is recovered', () => {
  const d = fresh('lock-stale');
  const file = path.join(d, 'audit.jsonl');
  const key = Buffer.alloc(32, 7);
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  fs.writeFileSync(file + '.lock', child.stdout.trim() + '\n');
  const rec = audit.append({ secret: 'DB_PASSWORD', mode: 'env', decision: 'allow' }, { file, key });
  assert.equal(rec.seq, 1);
  assert.equal(fs.existsSync(file + '.lock'), false);
});

test('audit append: the single-writer path leaves no lock and keeps the chain', () => {
  const d = fresh('lock-single');
  const file = path.join(d, 'audit.jsonl');
  const key = Buffer.alloc(32, 7);
  for (let i = 0; i < 5; i++) audit.append({ secret: 'DB_PASSWORD', mode: 'env', decision: 'allow' }, { file, key });
  assert.equal(fs.existsSync(file + '.lock'), false);
  assert.equal(audit.verify({ file, key }).ok, true);
  assert.equal(audit.lastRecord(file).seq, 5);
});

test('audit append: an old lock with a live reused pid is treated as stale', () => {
  const d = fresh('lock-old');
  const file = path.join(d, 'audit.jsonl');
  const key = Buffer.alloc(32, 7);
  fs.writeFileSync(file + '.lock', String(process.ppid) + '\n');
  age(file + '.lock', 3600);
  assert.equal(audit.append({ secret: 'DB_PASSWORD', mode: 'env', decision: 'allow' }, { file, key }).seq, 1);
});
