'use strict';

// Archive segments of the evidence log. `zn-gate evidence archive` closes the live log in a file under
// <log folder>/evidence-archive/ with a manifest next to it, and the new live log starts with a
// `segment-open` record whose prev_hash is the archived tip, so the hash chain stays one chain.
// The Python package writes and reads the same files (zn_gate/evidence.py).

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ARCHIVE_DIR_NAME = 'evidence-archive';
const MANIFEST_SUFFIX = '.manifest.json';
const MANIFEST_FORMAT_VERSION = 1;
const SEGMENT_OPEN_PHASE = 'segment-open';
const GENESIS = '0'.repeat(64);
const HASH_RE = /^[0-9a-f]{64}$/;
const READ_CHUNK = 1024 * 1024;
const MAX_LINE = 16 * 1024 * 1024;
const NOTICE_MAX_BYTES = 100 * 1024 * 1024;
const NOTICE_MAX_DAYS = 90;

class ArchiveError extends Error {}

function archiveDir(filePath) {
  return path.join(path.dirname(filePath), ARCHIVE_DIR_NAME);
}

function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(READ_CHUNK);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

function trimWs(buf) {
  let a = 0;
  let b = buf.length;
  while (a < b && (buf[a] === 0x20 || buf[a] === 0x09 || buf[a] === 0x0d)) a++;
  while (b > a && (buf[b - 1] === 0x20 || buf[b - 1] === 0x09 || buf[b - 1] === 0x0d)) b--;
  return buf.subarray(a, b);
}

/**
 * One pass over a log: sha256 of the bytes, the number of non-empty lines and the first and last of them.
 * Calls onProgress() never; a line longer than MAX_LINE is refused.
 */
function scanFile(file, limit) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = typeof limit === 'number' ? limit : fs.fstatSync(fd).size;
    const hash = crypto.createHash('sha256');
    const buf = Buffer.alloc(READ_CHUNK);
    let pos = 0;
    let count = 0;
    let first = null;
    let last = null;
    let pending = [];
    let pendingLen = 0;
    const finish = () => {
      const line = trimWs(Buffer.concat(pending, pendingLen));
      pending = [];
      pendingLen = 0;
      if (line.length === 0) return;
      count++;
      if (first === null) first = Buffer.from(line);
      last = Buffer.from(line);
    };
    while (pos < size) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
      if (n === 0) throw new ArchiveError('the log got shorter while it was read');
      const chunk = buf.subarray(0, n);
      hash.update(chunk);
      let start = 0;
      for (;;) {
        const nl = chunk.indexOf(0x0a, start);
        if (nl === -1) {
          pending.push(Buffer.from(chunk.subarray(start)));
          pendingLen += n - start;
          if (pendingLen > MAX_LINE) throw new ArchiveError('a line of the log is too long');
          break;
        }
        pending.push(Buffer.from(chunk.subarray(start, nl)));
        pendingLen += nl - start;
        finish();
        start = nl + 1;
      }
      pos += n;
    }
    if (pendingLen > 0) finish();
    return { size, sha256: hash.digest('hex'), count, first, last };
  } finally {
    fs.closeSync(fd);
  }
}

function parseObject(buf) {
  try {
    const v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf));
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function readFirstLine(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(READ_CHUNK);
    let pos = 0;
    let acc = Buffer.alloc(0);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n === 0) return trimWs(acc).length ? trimWs(acc) : null;
      pos += n;
      acc = Buffer.concat([acc, buf.subarray(0, n)]);
      let from = 0;
      for (;;) {
        const nl = acc.indexOf(0x0a, from);
        if (nl === -1) break;
        const line = trimWs(acc.subarray(from, nl));
        if (line.length) return Buffer.from(line);
        from = nl + 1;
      }
      acc = acc.subarray(from);
      if (acc.length > MAX_LINE) return null;
    }
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

/** The manifests in the archive folder, oldest first. Throws ArchiveError for one that cannot be read. */
function listManifests(filePath) {
  const dir = archiveDir(filePath);
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(MANIFEST_SUFFIX)).sort();
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw new ArchiveError(`Cannot read the archive folder ${dir}: ${e.code || e.message}`);
  }
  const all = names.map((name) => {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch (e) {
      throw new ArchiveError(`The archive manifest ${name} cannot be read: ${e.message}`);
    }
    const ok = data && typeof data === 'object'
      && data.format_version === MANIFEST_FORMAT_VERSION
      && typeof data.file === 'string' && path.basename(data.file) === data.file
      && HASH_RE.test(data.tip_hash) && HASH_RE.test(data.first_prev_hash) && HASH_RE.test(data.sha256)
      && Number.isInteger(data.count);
    if (!ok) throw new ArchiveError(`The archive manifest ${name} is not valid (format version ${MANIFEST_FORMAT_VERSION} expected).`);
    return { name, data, dir };
  });
  return chainOrder(all);
}

// Oldest first by the chain itself (each segment starts at the tip of the one before), not by file name: two
// archives in the same millisecond differ only by a suffix. A segment that does not link in is put last, so the
// check that walks them reports it.
function chainOrder(all) {
  const byPrev = new Map();
  for (const m of all) if (!byPrev.has(m.data.first_prev_hash)) byPrev.set(m.data.first_prev_hash, m);
  const ordered = [];
  const used = new Set();
  let cur = GENESIS;
  while (byPrev.has(cur) && !used.has(byPrev.get(cur))) {
    const m = byPrev.get(cur);
    used.add(m);
    ordered.push(m);
    cur = m.data.tip_hash;
  }
  const rest = all.filter((m) => !used.has(m)).sort((a, b) => {
    const ka = `${a.data.archived_at || ''} ${a.name}`;
    const kb = `${b.data.archived_at || ''} ${b.name}`;
    return ka < kb ? -1 : (ka > kb ? 1 : 0);
  });
  return ordered.concat(rest);
}

/**
 * Where the chain of a log starts: { hash } (genesis for a normal log), or the tip of the archived segment a
 * `segment-open` first record continues. { hash: GENESIS, error } when the log starts a segment but no manifest
 * with that tip exists, so the check fails closed with a clear message.
 */
function segmentStart(filePath) {
  const first = readFirstLine(filePath);
  if (first === null) return { hash: GENESIS };
  const rec = parseObject(first);
  if (!rec || rec.phase !== SEGMENT_OPEN_PHASE || typeof rec.prev_hash !== 'string' || rec.prev_hash === GENESIS) {
    return { hash: GENESIS };
  }
  let manifests;
  try {
    manifests = listManifests(filePath);
  } catch (e) {
    return { hash: GENESIS, error: e.message };
  }
  if (manifests.some((m) => m.data.tip_hash === rec.prev_hash)) return { hash: rec.prev_hash };
  return {
    hash: GENESIS,
    error: `The log starts a new segment that continues ${String(rec.prev_hash).slice(0, 8)}..., but no archive manifest with that tip hash was found in ${archiveDir(filePath)}. Put the archived segment and its manifest back there: without them the chain cannot be verified.`,
  };
}

function ensurePrivateDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function stamp(now) {
  return now.toISOString().replace(/[-:.]/g, '');
}

/**
 * Closes the live log into a linked segment. Under the writer's lock: the log is renamed to
 * <log folder>/evidence-archive/<timestamp>.jsonl (0600, folder 0700), a manifest is written next to it and the new
 * live log starts with a segment-open record chained to the archived tip. Nothing is deleted. Returns
 * { archived: false } when there is nothing to archive; throws ArchiveError when it refuses.
 */
function archiveEvidence(filePath, opts = {}) {
  const ev = require('./evidence');
  const now = opts.now || new Date();
  if (!fs.existsSync(filePath) || fs.statSync(filePath).size === 0) return { archived: false };

  // The chain is checked first, outside the lock (a writer must not wait for a long check); the lock
  // section below only hashes the file, so it stays short.
  const check = ev.verifyEvidenceLedger(filePath);
  if (!check.valid) {
    throw new ArchiveError(`the log does not verify, so it was not archived: ${check.error} ${ev.recoveryHint(filePath)}`);
  }

  const dir = archiveDir(filePath);
  const lockPath = filePath + '.lock';
  let token = null;
  let manifestPath = null;
  let newPath = null;
  let renamed = false;
  const target = { file: null };
  try {
    ensurePrivateDir(path.dirname(filePath));
    ensurePrivateDir(dir);
    try {
      token = ev.acquireLock(lockPath, opts.lockWaitMs === undefined ? 15000 : opts.lockWaitMs);
    } catch (e) {
      throw new ArchiveError(`cannot archive now: ${e.message}. Try again in a moment.`);
    }
    const scan = scanFile(filePath);
    if (scan.count === 0) return { archived: false };
    const lastRec = parseObject(scan.last);
    const firstRec = parseObject(scan.first);
    if (!lastRec || !firstRec || !HASH_RE.test(lastRec.record_hash) || !HASH_RE.test(firstRec.prev_hash)) {
      throw new ArchiveError('the log changed while it was read and its first or last record is not valid; nothing was archived.');
    }
    const tip = lastRec.record_hash;

    let base = stamp(now);
    for (let n = 1; fs.existsSync(path.join(dir, base + '.jsonl')) || fs.existsSync(path.join(dir, base + MANIFEST_SUFFIX)); n++) {
      base = `${stamp(now)}-${n}`;
    }
    target.file = path.join(dir, base + '.jsonl');
    manifestPath = path.join(dir, base + MANIFEST_SUFFIX);
    const manifest = {
      format_version: MANIFEST_FORMAT_VERSION,
      file: base + '.jsonl',
      count: scan.count,
      tip_hash: tip,
      first_prev_hash: firstRec.prev_hash,
      sha256: scan.sha256,
      bytes: scan.size,
      first_timestamp: typeof firstRec.timestamp === 'string' ? firstRec.timestamp : null,
      last_timestamp: typeof lastRec.timestamp === 'string' ? lastRec.timestamp : null,
      archived_at: now.toISOString(),
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });

    // The new log is written to a side file first, so the live path is never without a log for long.
    const open = ev.buildRecord({
      agent: 'zn-gate',
      phase: SEGMENT_OPEN_PHASE,
      tool_name: 'evidence-archive',
      verdict: 'allow',
      reason: `continues ${tip}`,
      payload: JSON.stringify({ archived_file: manifest.file, tip_hash: tip, count: scan.count }),
      engine: 'zn-gate',
    }, tip, true);
    newPath = filePath + '.segment-new';
    fs.writeFileSync(newPath, JSON.stringify(open) + '\n', { flag: 'wx', mode: 0o600 });

    if (typeof opts._beforeRename === 'function') opts._beforeRename();
    if (!ev.ownsLock(lockPath, token)) throw new ArchiveError('the write lock was taken over; nothing was archived.');
    // The log must still be the bytes that were hashed (a writer without the lock would change its size).
    if (fs.statSync(filePath).size !== scan.size) throw new ArchiveError('the log changed while it was archived; nothing was archived.');

    try {
      fs.renameSync(filePath, target.file);
    } catch (e) {
      throw new ArchiveError(`cannot move the log into ${dir}: ${e.code || e.message}. Nothing was archived.`);
    }
    renamed = true;
    try {
      fs.renameSync(newPath, filePath);
    } catch (e) {
      try { fs.renameSync(target.file, filePath); renamed = false; } catch { /* reported below */ }
      throw new ArchiveError(`cannot start the new log: ${e.code || e.message}.${renamed ? ` The archived log is at ${target.file}; move it back to ${filePath}.` : ' The log was put back.'}`);
    }
    newPath = null;
    if (process.platform !== 'win32') { try { fs.chmodSync(target.file, 0o600); } catch { /* best effort */ } }
    return { archived: true, file: target.file, manifest: manifestPath, count: scan.count, tip_hash: tip, sha256: scan.sha256 };
  } catch (e) {
    if (!renamed) {
      if (manifestPath) try { fs.unlinkSync(manifestPath); } catch { /* ignore */ }
    }
    if (e instanceof ArchiveError) throw e;
    throw new ArchiveError(`cannot archive: ${e.code || e.message}`);
  } finally {
    if (newPath) try { fs.unlinkSync(newPath); } catch { /* ignore */ }
    if (token !== null) ev.releaseLock(lockPath, token);
  }
}

function failResult(total, verified, index, error) {
  return { valid: false, total, verified, broken_index: index, error };
}

/**
 * `evidence --verify --all`: every archived segment in order (file hash against its manifest, chain inside the
 * segment, count and tip against the manifest, each segment starting where the one before ended), then the live log.
 * Returns the fields of verifyEvidenceLedger plus `segments` (archived segments checked).
 */
function verifyAllSegments(filePath) {
  const ev = require('./evidence');
  let manifests;
  try {
    manifests = listManifests(filePath);
  } catch (e) {
    return { ...failResult(0, 0, 0, e.message), segments: 0 };
  }
  let total = 0;
  let expect = GENESIS;
  let n = 0;
  for (const m of manifests) {
    const d = m.data;
    const segPath = path.join(m.dir, d.file);
    const label = `archived segment ${d.file}`;
    if (d.first_prev_hash !== expect) {
      const why = expect === GENESIS
        ? 'an earlier segment is missing (it does not start at the beginning of the chain)'
        : `the chain is broken between the segment before it and this one (it should continue ${expect.slice(0, 8)}...)`;
      return { ...failResult(total, total, total, `${label}: ${why}.`), segments: n };
    }
    if (!fs.existsSync(segPath)) {
      return { ...failResult(total, total, total, `${label} is missing: the chain is broken between this segment and the next. Put the file back next to its manifest.`), segments: n };
    }
    let sha;
    try { sha = sha256File(segPath); } catch (e) {
      return { ...failResult(total, total, total, `${label} cannot be read: ${e.code || e.message}`), segments: n };
    }
    if (sha !== d.sha256) {
      return { ...failResult(total, total, total, `${label} was modified: its SHA-256 does not match its manifest.`), segments: n };
    }
    const res = ev.verifyEvidenceLedger(segPath, { start: { hash: d.first_prev_hash } });
    if (!res.valid) {
      return { ...failResult(total + res.total, total + res.verified, total + (res.broken_index || 0), `${label}: ${res.error}`), segments: n };
    }
    let tip;
    try { tip = ev.getLastHash(segPath); } catch (e) { tip = null; }
    if (res.total !== d.count || tip !== d.tip_hash) {
      return { ...failResult(total, total, total, `${label} does not match its manifest (record count or tip hash differ).`), segments: n };
    }
    total += res.total;
    expect = d.tip_hash;
    n++;
  }
  if (n > 0) {
    const live = fs.existsSync(filePath) ? scanFile(filePath) : null;
    if (live === null || live.count === 0) {
      return { ...failResult(total, total, total, `the live log is missing or empty after the last archived segment, so its first record (segment-open) cannot be found. ${ev.recoveryHint(filePath)}`), segments: n };
    }
    const firstRec = parseObject(live.first);
    if (!firstRec || firstRec.prev_hash !== expect) {
      return { ...failResult(total, total, total, `the live log does not continue the last archived segment (it should start with a segment-open record that continues ${expect.slice(0, 8)}...).`), segments: n };
    }
  }
  const res = ev.verifyEvidenceLedger(filePath);
  return {
    ...res,
    total: total + res.total,
    verified: total + res.verified,
    broken_index: res.broken_index === null ? null : total + res.broken_index,
    segments: n,
  };
}

/**
 * A private copy of the whole chain (archived segments, then the live log) for `--include-archive`:
 * { path, cleanup }. The copy is a plain log from genesis, so the export and the pack read it as one chain.
 * Throws ArchiveError for a segment that is missing, not in order, or not what its manifest says.
 */
function buildFullLog(filePath) {
  const manifests = listManifests(filePath);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-archive-'));
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } };
  try {
    const copy = path.join(dir, 'evidence.jsonl');
    const out = fs.openSync(copy, 'wx', 0o600);
    try {
      let expect = GENESIS;
      const append = (file, expectedSha) => {
        const fd = fs.openSync(file, 'r');
        try {
          const size = fs.fstatSync(fd).size;
          const h = crypto.createHash('sha256');
          const buf = Buffer.alloc(READ_CHUNK);
          let pos = 0;
          let lastByte = 0x0a;
          while (pos < size) {
            const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
            if (n === 0) throw new ArchiveError('a log got shorter while it was read');
            h.update(buf.subarray(0, n));
            fs.writeSync(out, buf, 0, n);
            lastByte = buf[n - 1];
            pos += n;
          }
          if (size > 0 && lastByte !== 0x0a) fs.writeSync(out, '\n');
          if (expectedSha && h.digest('hex') !== expectedSha) {
            throw new ArchiveError(`${path.basename(file)} was modified: its SHA-256 does not match its manifest.`);
          }
        } finally {
          fs.closeSync(fd);
        }
      };
      for (const m of manifests) {
        const d = m.data;
        if (d.first_prev_hash !== expect) {
          throw new ArchiveError(`archived segment ${d.file} does not continue the one before it (a segment is missing or out of order).`);
        }
        const segPath = path.join(m.dir, d.file);
        if (!fs.existsSync(segPath)) throw new ArchiveError(`archived segment ${d.file} is missing.`);
        append(segPath, d.sha256);
        expect = d.tip_hash;
      }
      if (fs.existsSync(filePath)) append(filePath, null);
    } finally {
      fs.closeSync(out);
    }
    return { path: copy, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/** A one-line notice when the live log is over 100 MB or its first record is over 90 days old; null otherwise. */
function archiveNotice(filePath, opts = {}) {
  const maxBytes = opts.maxBytes === undefined ? NOTICE_MAX_BYTES : opts.maxBytes;
  const maxDays = opts.maxDays === undefined ? NOTICE_MAX_DAYS : opts.maxDays;
  const now = opts.now || new Date();
  let size;
  try { size = fs.statSync(filePath).size; } catch { return null; }
  if (!(size > 0)) return null;
  const reasons = [];
  if (size > maxBytes) reasons.push(`${Math.round(size / (1024 * 1024))} MB`);
  const first = readFirstLine(filePath);
  const rec = first ? parseObject(first) : null;
  const t = rec && typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : NaN;
  if (Number.isFinite(t)) {
    const days = Math.floor((now.getTime() - t) / 86400000);
    if (days > maxDays) reasons.push(`${days} days old`);
  }
  if (reasons.length === 0) return null;
  return `Notice: the evidence log is ${reasons.join(' and ')}. Archive it with: zn-gate evidence archive (nothing is deleted and the chain continues in the new log).`;
}

module.exports = {
  ArchiveError,
  archiveDir,
  listManifests,
  segmentStart,
  archiveEvidence,
  verifyAllSegments,
  buildFullLog,
  archiveNotice,
  scanFile,
  SEGMENT_OPEN_PHASE,
  MANIFEST_SUFFIX,
};
