'use strict';

// Claude Code settings keep their permission bits on hooks install and uninstall, and a cut-off write leaves no readable copy.
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const adapter = require('../lib/agents/claude-code');
const { writeFileAtomic, sweepStaleTemps } = require('../lib/broker/files');
const { tempDir } = require('./helpers/tmp');

const posix = { skip: process.platform === 'win32' && 'file modes are not enforced on Windows' };
const modeOf = (f) => fs.statSync(f).mode & 0o777;
const tmps = (dir) => fs.readdirSync(dir).filter((n) => n.endsWith('.zn-tmp'));

function withUmask(mask, fn) {
  const old = process.umask(mask);
  try { return fn(); } finally { process.umask(old); }
}

function setup(t, mode) {
  const home = tempDir(t, 'zn-keepmode-');
  const dir = path.join(home, '.claude');
  const file = path.join(dir, 'settings.json');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ model: 'x', env: { ZNFAKE_TOKEN: 'ZNFAKE_SECRET_0000' } }, null, 2));
  fs.chmodSync(file, mode);
  const opts = { scope: 'user', home, env: { CLAUDE_CONFIG_DIR: dir }, mcp: false, nodePath: '/usr/bin/node', cliPath: '/opt/zn-gate/bin/cli.js', runnerPath: '/opt/zn/lib/hooks/runner.js' };
  return { home, dir, file, opts };
}

for (const mask of [0o022, 0o077]) {
  for (const mode of [0o600, 0o640, 0o644, 0o664]) {
    test('settings.json stays ' + mode.toString(8) + ' after install and uninstall (umask ' + mask.toString(8).padStart(3, '0') + ')', posix, (t) => {
      withUmask(mask, () => {
        const { file, dir, opts } = setup(t, mode);
        adapter.install(opts);
        assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).hooks);
        assert.equal(modeOf(file), mode);
        adapter.install(opts);
        assert.equal(modeOf(file), mode);
        adapter.uninstall(opts);
        assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).hooks, undefined);
        assert.equal(modeOf(file), mode);
        assert.deepEqual(tmps(dir), []);
      });
    });
  }
}

test('a new user settings.json is owner-only, a new project one is not', posix, (t) => {
  withUmask(0o022, () => {
    const home = tempDir(t, 'zn-keepmode-new-');
    const projectDir = tempDir(t, 'zn-keepmode-proj-');
    const base = { home, mcp: false, nodePath: '/usr/bin/node', cliPath: '/opt/zn-gate/bin/cli.js', runnerPath: '/opt/zn/lib/hooks/runner.js' };
    adapter.install({ ...base, scope: 'user', env: { CLAUDE_CONFIG_DIR: path.join(home, '.claude') } });
    assert.equal(modeOf(path.join(home, '.claude', 'settings.json')), 0o600);
    adapter.install({ ...base, scope: 'project', projectDir, env: {} });
    assert.equal(modeOf(path.join(projectDir, '.claude', 'settings.json')), 0o644);
  });
});

test('the final mode is set on the temporary file before the rename, whatever the umask', posix, (t) => {
  for (const mask of [0o000, 0o022, 0o077]) {
    withUmask(mask, () => {
      const dir = tempDir(t, 'zn-keepmode-tmp-');
      const file = path.join(dir, 'out.json');
      const realRename = fs.renameSync;
      let seen = null;
      fs.renameSync = (from, to) => { seen = { name: path.basename(from), mode: modeOf(from) }; return realRename(from, to); };
      try { writeFileAtomic(file, 'x', 0o644); } finally { fs.renameSync = realRename; }
      assert.match(seen.name, /^\.out\.json\.\d+\.[0-9a-f]{16}\.zn-tmp$/);
      assert.equal(seen.mode, 0o644);
      assert.equal(modeOf(file), 0o644);
    });
  }
});

test('a write killed after the temporary file is created leaves it owner-only', posix, (t) => {
  for (const mask of [0o000, 0o022]) {
    withUmask(mask, () => {
      const dir = tempDir(t, 'zn-keepmode-kill-');
      const file = path.join(dir, 'settings.json');
      const realWrite = fs.writeFileSync;
      const realUnlink = fs.unlinkSync;
      fs.writeFileSync = () => { throw new Error('killed'); };
      // The process dies: nothing after the failing call runs, so the cleanup is skipped as well.
      fs.unlinkSync = () => {};
      try { assert.throws(() => writeFileAtomic(file, 'ZNFAKE_SECRET_0000', 0o644), /killed/); } finally { fs.writeFileSync = realWrite; fs.unlinkSync = realUnlink; }
      const left = tmps(dir);
      assert.equal(left.length, 1);
      assert.equal(modeOf(path.join(dir, left[0])), 0o600);
    });
  }
});

test('a leftover temporary file of a killed run is removed on the next write, a fresh or foreign one is not', posix, (t) => {
  const dir = tempDir(t, 'zn-keepmode-sweep-');
  const file = path.join(dir, 'settings.json');
  const stale = path.join(dir, '.settings.json.4242.0123456789abcdef.zn-tmp');
  const fresh = path.join(dir, '.settings.json.4243.fedcba9876543210.zn-tmp');
  const otherTarget = path.join(dir, '.other.json.4242.0123456789abcdef.zn-tmp');
  const lookalike = path.join(dir, '.settings.json.backup.zn-tmp');
  for (const f of [stale, fresh, otherTarget, lookalike]) fs.writeFileSync(f, 'ZNFAKE_SECRET_0000', { mode: 0o600 });
  const old = new Date(Date.now() - 3600 * 1000);
  for (const f of [stale, otherTarget, lookalike]) fs.utimesSync(f, old, old);
  writeFileAtomic(file, 'new');
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(fresh), true, 'a write that may still be running keeps its temporary file');
  assert.equal(fs.existsSync(otherTarget), true, 'another target\'s temporary file is not ours to remove');
  assert.equal(fs.existsSync(lookalike), true, 'only names in the helper\'s own pattern are removed');
});

test('install retries after a killed run: the stale copy is gone and the mode is kept', posix, (t) => {
  const { file, dir, opts } = setup(t, 0o600);
  const stale = path.join(dir, '.settings.json.999.0123456789abcdef.zn-tmp');
  fs.writeFileSync(stale, '{"env":{"ZNFAKE_TOKEN":"ZNFAKE_SECRET_0000"}}', { mode: 0o644 });
  const old = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(stale, old, old);
  adapter.install(opts);
  assert.deepEqual(tmps(dir), []);
  assert.equal(modeOf(file), 0o600);
});

test('sweepStaleTemps never follows a symlink that has the temporary name', posix, (t) => {
  const dir = tempDir(t, 'zn-keepmode-link-');
  const victim = path.join(dir, 'victim.txt');
  fs.writeFileSync(victim, 'keep');
  const link = path.join(dir, '.settings.json.1.0123456789abcdef.zn-tmp');
  fs.symlinkSync(victim, link);
  sweepStaleTemps(path.join(dir, 'settings.json'), Date.now() + 3600 * 1000);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'keep');
});
