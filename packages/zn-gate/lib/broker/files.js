'use strict';

/**
 * Where does a path live relative to git? Used by the restore policy
 * (write to an ignored file: restore; to a tracked file: keep the token) and
 * by secrets_render_file (values only in ignored paths or outside a repo).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// child_process is loaded on the first git call: most hook calls never ask git, and loading it costs a few milliseconds.
let spawnSyncLazy = null;
function spawnSync(...args) {
  if (!spawnSyncLazy) spawnSyncLazy = require('child_process').spawnSync;
  return spawnSyncLazy(...args);
}

function existingDir(p) {
  let cur = path.resolve(p);
  for (;;) {
    try {
      if (fs.statSync(cur).isDirectory()) return cur;
    } catch (_) { /* walk up */ }
    const parent = path.dirname(cur);
    if (parent === cur) return cur;
    cur = parent;
  }
}

/**
 * 'ignored' | 'tracked' | 'outside' | 'unknown'
 *   ignored: inside a git work tree and matched by .gitignore
 *   tracked: inside a git work tree and not ignored (could be committed)
 *   outside: not inside any git work tree
 *   unknown: git is not available; callers treat it as 'tracked'
 */
function gitStatusOf(file) {
  const abs = path.resolve(file);
  const dir = existingDir(path.dirname(abs));
  // git from the absolute PATH entries only: this runs inside hooks, whose current folder is the project.
  const exe = require('../exe');
  const git = exe.findProgram('git');
  if (!git) return 'unknown';
  // English messages (to tell "not a repository" from other failures), and no fsmonitor: core.fsmonitor in the
  // repository's own .git/config names a program that git would otherwise run.
  const env = { ...exe.programEnv(), LC_ALL: 'C', LANGUAGE: 'C' };
  const run = (args) => spawnSync(git, ['-c', 'core.fsmonitor=false', '-C', dir, ...args], { encoding: 'utf8', windowsHide: true, env });
  const top = run(['rev-parse', '--show-toplevel']);
  if (top.error) return 'unknown';
  // Only "not a git repository" means outside; any other failure (a repository git refuses to read, such as one owned by
  // someone else) is unknown, which callers treat as tracked.
  if (top.status !== 0) return /not a git repository/i.test(String(top.stderr || '')) ? 'outside' : 'unknown';
  const ign = run(['check-ignore', '-q', '--', abs]);
  if (ign.error) return 'unknown';
  if (ign.status === 0) return 'ignored';
  if (ign.status === 1) return 'tracked';
  return 'unknown';
}

/**
 * The path a file has, or would have once created: the nearest existing
 * ancestor with its symlinks resolved, then the rest of the path as typed.
 */
function resolveTarget(file, realpath) {
  const abs = path.resolve(file);
  const root = path.parse(abs).root;
  const parts = abs.slice(root.length).split(path.sep).filter(Boolean);
  // Walk down to the first name that does not exist (nothing below it can),
  // then resolve that ancestor once: a long path that does not exist costs one
  // check per existing level, not one realpath per missing one.
  let cur = root;
  let i = 0;
  while (i < parts.length) {
    const next = path.join(cur, parts[i]);
    if (!fs.existsSync(next)) break;
    cur = next;
    i++;
  }
  try {
    const real = realpath(cur);
    return path.join(real, ...parts.slice(i));
  } catch (_) {
    return abs;
  }
}

function realTargetOf(file) {
  return resolveTarget(file, fs.realpathSync);
}

/**
 * Like realTargetOf, but on Windows it uses the native call, which also turns 8.3 short names (JOSPRE~1\AWS~1\CREDEN~1)
 * into the long names the protected-path rules read: a short name of a folder with spaces or accents is not a prefix of its
 * long name. It only adds a candidate path for the rules to check; realTargetOf stays the identity of an approved location.
 * Elsewhere it is the same as realTargetOf. The platform and the resolver can be passed in for tests.
 */
function nativeTargetOf(file, { platform = process.platform, realpath = fs.realpathSync.native } = {}) {
  return platform === 'win32' ? resolveTarget(file, realpath) : realTargetOf(file);
}

/**
 * Every candidate target of a path for the protected-path rules: the realTargetOf result, plus nativeTargetOf on Windows only.
 * Off Windows nativeTargetOf is that same result, so it is not resolved again (one realpath per candidate, as before on Linux
 * and macOS paying for a second identical walk). Windows gets exactly the two targets it always had.
 */
function targetsOf(file, opts = {}) {
  const real = realTargetOf(file);
  return (opts.platform || process.platform) === 'win32' ? [real, nativeTargetOf(file, opts)] : [real];
}

const TMP_SUFFIX = '.zn-tmp';
const STALE_TMP_MS = 5 * 60 * 1000;
const TMP_REST = /^\d+\.[0-9a-f]{16}\.zn-tmp$/;

/**
 * Remove the temporary files that earlier writes to the same target left behind when the process was killed between
 * creating the temporary file and renaming it. Only names in this helper's own pattern (`.<name>.<pid>.<16 hex>.zn-tmp`)
 * are considered, only regular files of the current user, and only when they are older than a few minutes, so the
 * temporary file of a write that is running right now is never taken. Best effort.
 */
function sweepStaleTemps(file, now = Date.now()) {
  const dir = path.dirname(file);
  const prefix = '.' + path.basename(file) + '.';
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  let names;
  try { names = fs.readdirSync(dir); } catch (_) { return; }
  for (const name of names) {
    if (!name.startsWith(prefix) || !TMP_REST.test(name.slice(prefix.length))) continue;
    const full = path.join(dir, name);
    try {
      const st = fs.lstatSync(full);
      if (!st.isFile() || (uid !== null && st.uid !== uid) || now - st.mtimeMs < STALE_TMP_MS) continue;
      fs.unlinkSync(full);
    } catch (_) { /* best effort */ }
  }
}

/**
 * Write a file atomically with mode 0600 by default (best effort on Windows). The temporary file has an unpredictable name and
 * is created with O_EXCL, so a file that somebody else planted under any name is never opened (it would keep its owner and
 * access list through the rename); the rename then replaces the target in one step.
 *
 * The temporary file is always created owner-only (0600, whatever the umask and the mode asked for), so a copy left behind
 * by a killed process is never readable by others; the final mode is set on it just before the rename. Temporary files that
 * earlier cut-off writes of the same target left behind are removed first (see sweepStaleTemps). The temporary file is
 * flushed to disk before the rename and the folder after it, so a power cut leaves the old file or the new one, not an empty one.
 */
function writeFileAtomic(file, data, mode = 0o600) {
  sweepStaleTemps(file);
  const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + TMP_SUFFIX);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
      if (mode !== 0o600 && process.platform !== 'win32') fs.fchmodSync(fd, mode);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* best effort */ }
    throw e;
  }
  syncDir(path.dirname(file));
}

/** Flush a folder so a rename in it survives a power cut. POSIX only, best effort (some file systems refuse it). */
function syncDir(dir) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch (_) { /* best effort */ } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { /* ignore */ } }
  }
}

/** The permission bits of an existing file, or `fallback` when there is none: a rewrite keeps the mode, it never widens it. */
function modeOrDefault(file, fallback) {
  try { return fs.statSync(file).mode & 0o777; } catch (_) { return fallback; }
}

module.exports = { gitStatusOf, realTargetOf, nativeTargetOf, targetsOf, writeFileAtomic, modeOrDefault, sweepStaleTemps };
