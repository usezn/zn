'use strict';

/**
 * Shared atomic file writer for the small state files zn-gate keeps (config, pins, stats, agent settings, launchers,
 * session key). One place for the things a plain "temp file + rename" misses:
 *  - the temp file is created 0600 with O_EXCL and flushed (fsync) before the rename, and the folder is flushed after it
 *    (best effort, POSIX only), so a power cut leaves the old file or the new one, never an empty one;
 *  - temp files that an earlier killed writer left next to the target (they may hold tokens) are removed before the next
 *    write: only files with this writer's own temp-name pattern, regular files owned by this user, older than 60 s.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STALE_MS = 60 * 1000;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The temp names a writer of `base` has used, current and earlier ones. */
function tempPatterns(base) {
  const b = escapeRe(base);
  return [
    new RegExp('^\\.?' + b + '\\.\\d+\\.[0-9a-f]+\\.zn-tmp$'), // .<base>.<pid>.<hex>.zn-tmp (this helper)
    new RegExp('^\\.' + b + '\\.zn-tmp\\.\\d+\\.\\d+$'), // .<base>.zn-tmp.<pid>.<ms> (init)
    new RegExp('^' + b + '\\.\\d+(?:\\.[0-9a-f]+|\\.\\d+)?\\.tmp$'), // <base>.<pid>[.<hex>|.<ms>].tmp (config, pins, stats, session key)
  ];
}

/**
 * Remove the stale temp files of `base` in `dir`. Never throws. Returns how many were removed.
 * Only a regular file (not a link) of this user, with the writer's exact temp name and older than minAgeMs, is touched.
 */
function sweepStaleTemps(dir, base, { now = Date.now(), minAgeMs = STALE_MS } = {}) {
  let names;
  try { names = fs.readdirSync(dir); } catch (_) { return 0; }
  const pats = tempPatterns(base);
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  let removed = 0;
  for (const name of names) {
    if (!pats.some((re) => re.test(name))) continue;
    const full = path.join(dir, name);
    try {
      const st = fs.lstatSync(full);
      if (!st.isFile()) continue;
      if (uid !== null && st.uid !== uid) continue;
      if (now - st.mtimeMs < minAgeMs) continue;
      fs.unlinkSync(full);
      removed++;
    } catch (_) { /* gone already or not ours */ }
  }
  return removed;
}

function fsyncDir(dir) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch (_) { /* best effort: some file systems refuse it */ } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { /* ignore */ } }
  }
}

function renameRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(from, to); return; } catch (err) {
      // Windows refuses to replace a file another process is reading; retry briefly.
      if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
}

function effectiveMode(mode) {
  let mask = 0;
  try { mask = process.umask(); } catch (_) { /* worker thread */ }
  return mode & ~mask;
}

/**
 * Write `data` (string or Buffer) to `file` atomically with the final `mode` (default 0600; a wider mode is reduced by the
 * umask, as a plain open would). The temp file is always created 0600. Options: sweep (default true), dirSync (default true).
 */
function writeFileAtomic(file, data, mode = 0o600, { sweep = true, dirSync = true } = {}) {
  const dir = path.dirname(file);
  const base = path.basename(file);
  if (sweep) sweepStaleTemps(dir, base);
  const tmp = path.join(dir, '.' + base + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.zn-tmp');
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
      if (mode !== 0o600 && process.platform !== 'win32') fs.fchmodSync(fd, effectiveMode(mode));
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    renameRetry(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* best effort */ }
    throw e;
  }
  if (dirSync) fsyncDir(dir);
}

/** Copy src to dest atomically (temp + rename), keeping the mode of src. Overwrites dest like fs.copyFileSync. */
function copyFileAtomic(src, dest) {
  const st = fs.statSync(src);
  writeFileAtomic(dest, fs.readFileSync(src), st.mode & 0o777);
}

module.exports = { writeFileAtomic, copyFileAtomic, sweepStaleTemps, fsyncDir, STALE_MS };
