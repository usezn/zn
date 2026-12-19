'use strict';
// The directory helpers of lib/compile-cache.js: private-directory check, cache location, opt-out.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { isPrivateDir, cacheRoot, enable } = require('../lib/compile-cache');

const posix = process.platform !== 'win32';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zn-cc-dir-'));
}

test('isPrivateDir is true for a real directory with mode 0700 owned by this user', { skip: !posix && 'POSIX folder modes (0700)' }, () => {
  const base = tmp();
  try {
    const dir = path.join(base, 'private');
    fs.mkdirSync(dir);
    fs.chmodSync(dir, 0o700);
    assert.strictEqual(isPrivateDir(dir), true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('isPrivateDir is false for a symlink to a private directory', () => {
  const base = tmp();
  try {
    const dir = path.join(base, 'private');
    fs.mkdirSync(dir, { mode: 0o700 });
    const link = path.join(base, 'link');
    try {
      fs.symlinkSync(dir, link, 'dir');
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) return; // no symlink right here
      throw err;
    }
    assert.strictEqual(isPrivateDir(link), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('isPrivateDir is false when group or others can write', { skip: !posix && 'POSIX folder modes (0700)' }, () => {
  const base = tmp();
  try {
    const dir = path.join(base, 'open');
    fs.mkdirSync(dir);
    fs.chmodSync(dir, 0o777);
    assert.strictEqual(isPrivateDir(dir), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('isPrivateDir is false for a folder others can read and enter (0755), unless only writes are checked', { skip: !posix && 'POSIX folder modes (0700)' }, () => {
  const base = tmp();
  try {
    const dir = path.join(base, 'shared');
    fs.mkdirSync(dir);
    fs.chmodSync(dir, 0o755);
    assert.strictEqual(isPrivateDir(dir), false);
    assert.strictEqual(isPrivateDir(dir, false), true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('cacheRoot resolves the ~/.zn it is given to an absolute path', () => {
  const base = tmp();
  try {
    assert.strictEqual(cacheRoot(base), path.join(base, 'cache', 'compile'));
    const rel = path.relative(process.cwd(), base);
    const root = cacheRoot(rel);
    assert.ok(path.isAbsolute(root));
    assert.strictEqual(root, path.join(path.resolve(rel), 'cache', 'compile'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('cacheRoot is ~/.zn/cache/compile in the home of the account', () => {
  const root = cacheRoot();
  assert.strictEqual(root, path.join(path.resolve(os.userInfo().homedir), '.zn', 'cache', 'compile'));
});

// The environment of the agent is set by the project it works in: a cache folder it names would hold code the hook runs
// without the launcher's hash check seeing it.
test('cacheRoot ignores ZN_HOME, HOME and NODE_COMPILE_CACHE', () => {
  const base = tmp();
  try {
    const code = 'console.log(require(' + JSON.stringify(require.resolve('../lib/compile-cache')) + ').cacheRoot())';
    const env = { ...process.env, HOME: base, USERPROFILE: base, ZN_HOME: path.join(base, 'zn'), NODE_COMPILE_CACHE: path.join(base, 'nc') };
    const res = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env });
    assert.strictEqual(res.status, 0, res.stderr);
    assert.strictEqual(res.stdout.trim(), path.join(path.resolve(os.userInfo().homedir), '.zn', 'cache', 'compile'));
    assert.ok(!res.stdout.includes(base));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('enable returns null and creates nothing when ZN_NO_COMPILE_CACHE is set', () => {
  const base = tmp();
  try {
    const home = path.join(base, 'zn-home');
    assert.strictEqual(enable({ ZN_NO_COMPILE_CACHE: '1' }, home), null);
    assert.strictEqual(fs.existsSync(home), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ---- a temporary account home: new, existing, foreign and unwritable folders ----

const isRoot = posix && typeof process.getuid === 'function' && process.getuid() === 0;

// Run enable() in a child whose account home is `home` (set through the tests-only hook of lib/stats.js, as the environment is not
// read), so the process-wide compile cache of the runner is not involved.
function enableWithHome(home) {
  const code = 'require(' + JSON.stringify(require.resolve('../lib/stats')) + ')._useRealHome(() => ' + JSON.stringify(home) + '); ' +
    'const r = require(' + JSON.stringify(require.resolve('../lib/compile-cache')) +
    ').enable(); console.log(JSON.stringify(r));';
  const env = { ...process.env };
  delete env.ZN_HOME;
  delete env.ZN_NO_COMPILE_CACHE;
  delete env.NODE_COMPILE_CACHE;
  const res = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env });
  assert.strictEqual(res.status, 0, res.stderr);
  return JSON.parse(res.stdout.trim());
}

const hasCompileCache = typeof require('module').enableCompileCache === 'function';

test('enable without ~/.zn does not create it and runs without the cache', { skip: !posix && 'POSIX folder modes (0700)' }, () => {
  const base = tmp();
  try {
    assert.strictEqual(enableWithHome(base), null);
    assert.strictEqual(fs.existsSync(path.join(base, '.zn')), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('enable in a home with ~/.zn creates private folders under it', { skip: (!posix && 'POSIX folder modes (0700)') || (!hasCompileCache && 'this Node.js has no module compile cache') }, () => {
  const base = tmp();
  try {
    fs.mkdirSync(path.join(base, '.zn'), { mode: 0o700 });
    const dir = enableWithHome(base);
    assert.ok(dir, 'a cache directory is returned');
    assert.strictEqual(fs.realpathSync(dir), fs.realpathSync(path.join(base, '.zn', 'cache', 'compile')));
    for (const d of [path.join(base, '.zn'), path.join(base, '.zn', 'cache'), path.join(base, '.zn', 'cache', 'compile')]) {
      assert.strictEqual(fs.statSync(d).mode & 0o077, 0, d + ' must be private');
      assert.strictEqual(isPrivateDir(d), true);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('enable reuses an existing private ~/.zn and keeps its files', { skip: (!posix && 'POSIX folder modes (0700)') || (!hasCompileCache && 'this Node.js has no module compile cache') }, () => {
  const base = tmp();
  try {
    const zn = path.join(base, '.zn');
    fs.mkdirSync(zn, { mode: 0o700 });
    fs.writeFileSync(path.join(zn, 'keep.txt'), 'x');
    const dir = enableWithHome(base);
    assert.ok(dir);
    assert.strictEqual(fs.readFileSync(path.join(zn, 'keep.txt'), 'utf8'), 'x');
    // A second call finds the folders it made and still succeeds.
    assert.strictEqual(enableWithHome(base), dir);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('enable is skipped when ~/.zn is open to other users', { skip: !posix && 'POSIX folder modes (0700)' }, () => {
  const base = tmp();
  try {
    const zn = path.join(base, '.zn');
    fs.mkdirSync(zn);
    fs.chmodSync(zn, 0o775);
    assert.strictEqual(enableWithHome(base), null);
    assert.strictEqual(fs.existsSync(path.join(zn, 'cache')), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('a folder owned by another user is not private (needs root to set up)', { skip: !isRoot && 'needs root to set up a folder owned by another user, which Windows does not have' }, () => {
  const base = tmp();
  try {
    const zn = path.join(base, '.zn');
    fs.mkdirSync(zn, { mode: 0o700 });
    fs.chownSync(zn, 65534, 65534);
    assert.strictEqual(isPrivateDir(zn), false);
    assert.strictEqual(enable({}, zn), null);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('enable is skipped when HOME cannot be written to', { skip: (!posix || isRoot) && 'POSIX only: and not as root: POSIX folder modes do not bind root' }, () => {
  const base = tmp();
  try {
    fs.chmodSync(base, 0o500);
    assert.strictEqual(enableWithHome(base), null);
    assert.strictEqual(fs.existsSync(path.join(base, '.zn')), false);
  } finally {
    fs.chmodSync(base, 0o700);
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// Node.js runs a cached entry in place of the source the hook launcher checked, so a cache folder that others can enter or write, or
// one that holds a link or a folder open to writes, is not used at all.
test('enable is skipped when the cache folder is not owner-only or holds an entry others can write', { skip: (!posix && 'POSIX folder modes (0700)') || (!hasCompileCache && 'this Node.js has no module compile cache') }, () => {
  const base = tmp();
  try {
    const compile = path.join(base, '.zn', 'cache', 'compile');
    fs.mkdirSync(path.join(base, '.zn'), { mode: 0o700 });
    assert.ok(enableWithHome(base));
    fs.chmodSync(compile, 0o755);
    assert.strictEqual(enableWithHome(base), null, 'a 0755 compile folder');
    fs.chmodSync(compile, 0o700);
    fs.chmodSync(path.dirname(compile), 0o755);
    assert.strictEqual(enableWithHome(base), null, 'a 0755 cache folder');
    fs.chmodSync(path.dirname(compile), 0o700);
    const entry = path.join(compile, 'planted');
    fs.mkdirSync(entry, { mode: 0o700 });
    fs.chmodSync(entry, 0o777);
    assert.strictEqual(enableWithHome(base), null, 'an entry others can write');
    fs.rmSync(entry, { recursive: true, force: true });
    const elsewhere = path.join(base, 'elsewhere');
    fs.mkdirSync(elsewhere, { mode: 0o700 });
    fs.symlinkSync(elsewhere, entry);
    assert.strictEqual(enableWithHome(base), null, 'an entry that is a link');
    fs.rmSync(entry, { force: true });
    assert.ok(enableWithHome(base), 'usable again once the entries are private');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
