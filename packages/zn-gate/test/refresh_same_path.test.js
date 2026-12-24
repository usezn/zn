'use strict';
/*
 * refreshLaunchers decides whether a launcher points at this package's runner by comparing the two paths after
 * resolving links (samePath / realOrSame in lib/agents/refresh.js). These cases cover that comparison through the
 * public function: the same path written two ways, a link to the runner on either side, and a runner path that
 * does not exist (or is a broken link). Every path is inside a temporary directory; the digests are fake.
 */
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const launcher = require('../lib/agents/launcher');
const refresh = require('../lib/agents/refresh');
const { tempDir } = require('./helpers/tmp');

const posix = process.platform !== 'win32';
const OLD_DIGEST = '00'.repeat(32);

function setup(t) {
  const home = tempDir(t, 'zn-refresh-same-');
  const env = { HOME: home, ZN_HOME: path.join(home, '.zn') };
  const pkg = tempDir(t, 'zn-refresh-same-pkg-');
  const runner = path.join(pkg, 'runner.js');
  fs.writeFileSync(runner, 'process.exit(0);\n');
  return { home, env, pkg, runner };
}

// Writes the codex launcher with the given runner path and an old digest, so a refresh would change it.
function writeOld(ctx, recordedRunner) {
  launcher.writeLauncher('codex', process.execPath, recordedRunner, { env: ctx.env, home: ctx.home, runnerDigest: OLD_DIGEST });
  const file = launcher.launcherFile('codex', { env: ctx.env, home: ctx.home });
  return { file, before: fs.readFileSync(file, 'utf8') };
}

function recordedRunner(text) {
  return /^ZN_RUNNER='([^'\n]+)'$/m.exec(text)[1];
}

function run(ctx, extra = {}) {
  return refresh.refreshLaunchers({ env: ctx.env, home: ctx.home, runnerPath: ctx.runner, global: false, ...extra });
}

test('same path: the identical path is the same runner and the launcher is refreshed', { skip: !posix && 'POSIX only: the same-path check depends on symbolic links to the runner' }, (t) => {
  const ctx = setup(t);
  const l = writeOld(ctx, ctx.runner);
  assert.deepEqual(run(ctx), ['codex']);
  const after = fs.readFileSync(l.file, 'utf8');
  assert.notEqual(after, l.before);
  assert.equal(recordedRunner(after), ctx.runner);
});

test('same path: the same file written with a ./ and a .. segment is the same runner', { skip: !posix && 'POSIX only: the same-path check depends on symbolic links to the runner' }, (t) => {
  const ctx = setup(t);
  fs.mkdirSync(path.join(ctx.pkg, 'sub'));
  const spelled = ctx.pkg + '/./sub/../runner.js';
  const l = writeOld(ctx, spelled);
  assert.equal(recordedRunner(l.before), spelled);
  assert.deepEqual(run(ctx), ['codex']);
  assert.equal(recordedRunner(fs.readFileSync(l.file, 'utf8')), ctx.runner);
});

test('same path: a launcher that records a link to the runner is refreshed, also for a local install', { skip: !posix && 'POSIX only: the same-path check depends on symbolic links to the runner' }, (t) => {
  const ctx = setup(t);
  const link = path.join(tempDir(t, 'zn-refresh-same-link-'), 'runner-link.js');
  fs.symlinkSync(ctx.runner, link);
  const l = writeOld(ctx, link);
  assert.equal(recordedRunner(l.before), link);
  assert.deepEqual(run(ctx), ['codex']);
  assert.equal(recordedRunner(fs.readFileSync(l.file, 'utf8')), ctx.runner);
});

test('same path: a runner path given as a link matches the launcher that records the real file', { skip: !posix && 'POSIX only: the same-path check depends on symbolic links to the runner' }, (t) => {
  const ctx = setup(t);
  const l = writeOld(ctx, ctx.runner);
  const link = path.join(tempDir(t, 'zn-refresh-same-link-'), 'runner-link.js');
  fs.symlinkSync(ctx.runner, link);
  assert.deepEqual(run(ctx, { runnerPath: link }), ['codex']);
  assert.notEqual(fs.readFileSync(l.file, 'utf8'), l.before);
});

test('same path: a link to another file is not the same runner and the launcher is left alone', { skip: !posix && 'POSIX only: the same-path check depends on symbolic links to the runner' }, (t) => {
  const ctx = setup(t);
  const other = path.join(tempDir(t, 'zn-refresh-same-other-'), 'runner.js');
  fs.writeFileSync(other, 'process.exit(0);\n');
  const link = path.join(tempDir(t, 'zn-refresh-same-link-'), 'runner-link.js');
  fs.symlinkSync(other, link);
  const l = writeOld(ctx, link);
  assert.deepEqual(run(ctx), []);
  assert.deepEqual(run(ctx, { global: true }), []);
  assert.equal(fs.readFileSync(l.file, 'utf8'), l.before);
});

test('same path: a recorded runner that does not exist is not the same runner; only a global install repoints it', { skip: !posix && 'POSIX only: the same-path check depends on symbolic links to the runner' }, (t) => {
  const ctx = setup(t);
  const missing = path.join(ctx.pkg, 'old-prefix', 'runner.js');
  const l = writeOld(ctx, missing);
  assert.equal(fs.existsSync(missing), false);
  assert.deepEqual(run(ctx), []);
  assert.equal(fs.readFileSync(l.file, 'utf8'), l.before);
  assert.deepEqual(run(ctx, { global: true }), ['codex']);
  assert.equal(recordedRunner(fs.readFileSync(l.file, 'utf8')), ctx.runner);
});

test('same path: a recorded broken link counts as a missing runner', { skip: !posix && 'POSIX only: the same-path check depends on symbolic links to the runner' }, (t) => {
  const ctx = setup(t);
  const link = path.join(tempDir(t, 'zn-refresh-same-link-'), 'runner-link.js');
  fs.symlinkSync(path.join(ctx.pkg, 'removed.js'), link);
  const l = writeOld(ctx, link);
  assert.deepEqual(run(ctx), []);
  assert.equal(fs.readFileSync(l.file, 'utf8'), l.before);
  assert.deepEqual(run(ctx, { global: true }), ['codex']);
  assert.equal(recordedRunner(fs.readFileSync(l.file, 'utf8')), ctx.runner);
});
