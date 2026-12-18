'use strict';
process.env.ZN_STATS = 'off';

// `evidence --export --output` never writes over the evidence log itself, nor over a link or a hard link to it.
// The check runs before the output is opened, so the log is left as it was and the command exits 2.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const ev = require('../lib/evidence');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const REFUSAL = /the output file is the evidence log itself; choose another path/;

function tryCreateLink(t, makeLink, reason) {
  try {
    makeLink();
    return true;
  } catch (err) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES', 'ENOTSUP'].includes(err && err.code)) {
      t.skip(reason);
      return false;
    }
    throw err;
  }
}

function setup(t) {
  const home = tempDir(t, 'zn-export-same-');
  const file = path.join(home, '.zn', 'evidence.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let i = 0; i < 2; i++) {
    const r = ev.logEvidence({
      agent: 'test-agent', phase: 'tool-call', tool_name: `tool${i}`, payload: `payload ${i}`,
      verdict: 'allow', latency_us: i, engine: 'test',
    }, file, { noStats: true });
    assert.ok(r, 'record written');
  }
  return { home, file };
}

function run(home, args) {
  return spawnSync(process.execPath, [CLI, 'evidence', ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' },
  });
}

function assertRefused(r, file, before) {
  assert.equal(r.status, 2);
  assert.match(r.stderr, REFUSAL);
  assert.ok(before.length > 0, 'the log had records before the export');
  assert.ok(fs.readFileSync(file).equals(before), 'the evidence log is unchanged');
}

test('export onto the evidence log path itself is refused and the log is kept', (t) => {
  const { home, file } = setup(t);
  const before = fs.readFileSync(file);
  const r = run(home, ['--export', '--format', 'jsonl', '--output', file]);
  assertRefused(r, file, before);
});

test('export onto a symlink to the evidence log is refused and the log is kept', (t) => {
  const { home, file } = setup(t);
  const link = path.join(home, 'alias.jsonl');
  if (!tryCreateLink(t, () => fs.symlinkSync(file, link), 'symbolic links need privileges on Windows')) return;
  const before = fs.readFileSync(file);
  const r = run(home, ['--export', '--format', 'jsonl', '--output', link]);
  assertRefused(r, file, before);
  assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link is still a link');
});

test('export onto a hard link to the evidence log is refused and the log is kept', (t) => {
  const { home, file } = setup(t);
  const hard = path.join(home, 'copy.jsonl');
  if (!tryCreateLink(t, () => fs.linkSync(file, hard), 'hard links are refused on this Windows filesystem')) return;
  const before = fs.readFileSync(file);
  const r = run(home, ['--export', '--format', 'jsonl', '--output', hard]);
  assertRefused(r, file, before);
});

test('export to a normal different path still works and leaves the log alone', (t) => {
  const { home, file } = setup(t);
  const before = fs.readFileSync(file);
  const out = path.join(home, 'export.out');
  const r = run(home, ['--export', '--format', 'jsonl', '--output', out]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Exported 2 audit records/);
  const lines = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  for (const l of lines) JSON.parse(l);
  assert.ok(fs.readFileSync(file).equals(before), 'the evidence log is unchanged');
});

test('export onto a symlink to another file is refused and that file is kept', (t) => {
  const { home, file } = setup(t);
  const decoy = path.join(home, 'decoy.txt');
  fs.writeFileSync(decoy, 'keep me');
  const link = path.join(home, 'export.jsonl');
  if (!tryCreateLink(t, () => fs.symlinkSync(decoy, link), 'symbolic links need privileges on Windows')) return;
  const before = fs.readFileSync(file);
  const r = run(home, ['--export', '--format', 'jsonl', '--output', link]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /is a link to another file\. zn-gate does not write through links/);
  assert.equal(fs.readFileSync(decoy, 'utf8'), 'keep me');
  assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link is still a link');
  assert.ok(fs.readFileSync(file).equals(before), 'the evidence log is unchanged');
});

test('export onto a dangling symlink is refused and creates nothing at its target', (t) => {
  const { home } = setup(t);
  const target = path.join(home, 'not-there.txt');
  const link = path.join(home, 'export.jsonl');
  if (!tryCreateLink(t, () => fs.symlinkSync(target, link), 'symbolic links need privileges on Windows')) return;
  const r = run(home, ['--export', '--format', 'jsonl', '--output', link]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /is a link to another file/);
  assert.equal(fs.existsSync(target), false);
});

test('export onto an existing regular file replaces its content', (t) => {
  const { home } = setup(t);
  const out = path.join(home, 'export.out');
  fs.writeFileSync(out, 'x'.repeat(5000));
  const r = run(home, ['--export', '--format', 'jsonl', '--output', out]);
  assert.equal(r.status, 0);
  const lines = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  assert.ok(!fs.readFileSync(out, 'utf8').includes('xxxx'));
});

test('a link planted after the checks is replaced, not followed', (t) => {
  const { home } = setup(t);
  const decoy = path.join(home, 'decoy.txt');
  fs.writeFileSync(decoy, 'keep me');
  const out = path.join(home, 'export.jsonl');
  fs.writeFileSync(out, 'old');
  const marker = path.join(home, 'planted.marker');
  // Preload: once the temporary file is created (after every check), the output path becomes a symlink to decoy.
  const preload = path.join(home, 'plant.js');
  fs.writeFileSync(preload, [
    "const fs = require('fs');",
    'const real = fs.openSync;',
    'fs.openSync = function (p, ...rest) {',
    '  const fd = real.call(this, p, ...rest);',
    "  if (String(p).includes('.zn-export-') && !fs.existsSync(process.env.ZN_TEST_MARKER)) {",
    '    try {',
    '      fs.unlinkSync(process.env.ZN_TEST_OUT);',
    '      fs.symlinkSync(process.env.ZN_TEST_DECOY, process.env.ZN_TEST_OUT);',
    "      fs.writeFileSync(process.env.ZN_TEST_MARKER, 'planted');",
    '    } catch (e) { /* no link privilege here: the test skips below */ }',
    '  }',
    '  return fd;',
    '};',
  ].join('\n'));
  const r = spawnSync(process.execPath, [CLI, 'evidence', '--export', '--format', 'jsonl', '--output', out], {
    encoding: 'utf8',
    env: {
      ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', NODE_OPTIONS: `--require ${preload}`,
      ZN_TEST_OUT: out, ZN_TEST_DECOY: decoy, ZN_TEST_MARKER: marker,
    },
  });
  if (!fs.existsSync(marker)) {
    if (!fs.existsSync(out)) fs.writeFileSync(out, '');
    t.skip('symbolic links cannot be created here');
    return;
  }
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(decoy, 'utf8'), 'keep me', 'the link target was not touched');
  assert.equal(fs.lstatSync(out).isSymbolicLink(), false, 'the link itself was replaced');
  assert.equal(fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).length, 2);
  assert.deepEqual(fs.readdirSync(home).filter((n) => n.endsWith('.tmp')), []);
});
