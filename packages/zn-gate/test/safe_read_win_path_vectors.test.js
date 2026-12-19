'use strict';

// Shared vectors with zn-gate-py (tests/test_safe_read_win_path_vectors.py): the same file is run through the safe read
// (lib/read-regular.js), the Windows spelling helpers (lib/win-path.js) and the containment check (lib/path-outside.js).
// Special files (pipes, devices, link loops) are made inside a temporary folder only; nothing outside it is read.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { readRegularText } = require('../lib/read-regular');
const { normalizeWin32Spelling, dropStreamsAndDots } = require('../lib/win-path');
const { outsideRel } = require('../lib/path-outside');
const vectors = require('./fixtures/safe_read_win_path_vectors.json');

const posix = process.platform !== 'win32';
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

function decide(file) {
  try {
    return { decision: 'ok', text: readRegularText(file) };
  } catch (e) {
    if (e.code === 'ENOTREG') return { decision: 'not_regular', code: 'ENOTREG' };
    if (e.code === 'ERR_INVALID_ARG_VALUE') return { decision: 'invalid', code: e.code };
    return { decision: e.code, code: e.code };
  }
}

function build(dir, v, made) {
  const p = path.join(dir, v.id);
  const [kind, arg] = [v.make.split(':')[0], v.make.slice(v.make.indexOf(':') + 1)];
  switch (kind) {
    case 'file': fs.writeFileSync(p, v.hex ? Buffer.from(v.hex, 'hex') : v.content); return p;
    case 'sparse': { const fd = fs.openSync(p, 'w'); fs.ftruncateSync(fd, v.size); fs.closeSync(fd); return p; }
    case 'dir': fs.mkdirSync(p); return p;
    case 'fifo': execFileSync('mkfifo', [p]); return p;
    case 'device': return arg;
    case 'link': fs.symlinkSync(arg.startsWith('/') ? arg : made[arg], p); return p;
    case 'chain': { const a = path.join(dir, v.id + '.1'); const b = path.join(dir, v.id + '.2'); fs.symlinkSync(made[arg], a); fs.symlinkSync(a, b); fs.symlinkSync(b, p); return p; }
    case 'loop_self': fs.symlinkSync(p, p); return p;
    case 'loop_pair': fs.symlinkSync(p + '.b', p); fs.symlinkSync(p, p + '.b'); return p;
    case 'dangling': fs.symlinkSync(path.join(dir, 'nowhere'), p); return p;
    case 'missing': return p;
    case 'empty_path': return '';
    case 'toolong': return path.join(dir, 'x'.repeat(5000));
    case 'nul': return p + '\0x';
    case 'unreadable': fs.writeFileSync(p, 'secret'); fs.chmodSync(p, 0); return p;
    default: throw new Error('unknown make ' + v.make);
  }
}

test('safe read: every vector gives the shared decision', { skip: !posix && 'POSIX special files' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-safe-read-'));
  const made = {};
  try {
    for (const v of vectors.read) {
      if (v.skip_if_root && isRoot) continue;
      made[v.id] = build(dir, v, made);
      const r = decide(made[v.id]);
      assert.equal(r.decision, v.decision, v.id + ': ' + JSON.stringify(r));
      if (v.detail) assert.equal(r.code, v.detail.node, v.id);
      if ('content' in v) assert.equal(r.text, v.content, v.id);
      if (v.size) assert.equal(Buffer.byteLength(r.text), v.size, v.id);
    }
  } finally {
    for (const v of vectors.read) { try { if (v.skip_if_root && isRoot) fs.chmodSync(made[v.id], 0o600); } catch (_) { /* gone */ } }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('win spellings: normalizeWin32Spelling and dropStreamsAndDots give the shared answers', () => {
  for (const v of vectors.win) {
    const n = normalizeWin32Spelling(v.in);
    // The doubled-backslash device prefixes are mapped here (the stricter answer): python_after_doubled_prefix_fix is the
    // answer the Python side gives once its own fix lands, and until then it accepts either.
    const want = v.python_after_doubled_prefix_fix || v;
    assert.deepEqual([n.text, n.unresolved], [want.norm, want.unresolved], JSON.stringify(v.in));
    assert.equal(dropStreamsAndDots(v.in), v.drop, JSON.stringify(v.in));
  }
});

test('containment: outsideRel gives the shared answers with POSIX and Windows rules', () => {
  for (const v of vectors.rel) {
    assert.equal(outsideRel(v.rel, path.posix), v.posix, 'posix ' + JSON.stringify(v.rel));
    assert.equal(outsideRel(v.rel, path.win32), v.win, 'win32 ' + JSON.stringify(v.rel));
  }
});
