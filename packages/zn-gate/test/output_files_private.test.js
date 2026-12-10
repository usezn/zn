'use strict';
// zn audit --output and evidence --export --manifest create their files 0600 even under umask 0.
// Temporary folders and invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { logEvidence } = require('../lib/evidence');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const posix = process.platform !== 'win32';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-out-modes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runUmask0(args, opts) {
  const old = process.umask(0);
  try {
    return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 60000, ...opts });
  } finally {
    process.umask(old);
  }
}

test('evidence --export --manifest writes the manifest 0600 under umask 0', { skip: !posix }, (t) => {
  const dir = tmp(t);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const log = path.join(home, 'evidence.jsonl');
  logEvidence({ tool: 'Read', verdict: 'allow', rule: 'none' }, log, { noStats: true });
  const out = path.join(dir, 'export.jsonl');
  const r = runUmask0(['evidence', '--export', '--output', out, '--manifest'],
    { env: { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: home, ZN_EVIDENCE_FILE: log, ZN_STATS: 'off' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  assert.equal(fs.statSync(out + '.manifest.json').mode & 0o777, 0o600);
});

test('zn audit --output writes a new report 0600 under umask 0 and keeps the mode of an existing file', { skip: !posix }, (t) => {
  const dir = tmp(t);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const proj = path.join(dir, 'proj');
  fs.mkdirSync(proj);
  const env = { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: path.join(home, '.zn'), ZN_STATS: 'off' };
  const out = path.join(dir, 'report.json');
  const r = runUmask0(['audit', proj, '--format', 'json', '--output', out], { env, cwd: dir });
  assert.ok(fs.existsSync(out), r.stderr);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  const kept = path.join(dir, 'kept.json');
  fs.writeFileSync(kept, '');
  fs.chmodSync(kept, 0o640);
  runUmask0(['audit', proj, '--format', 'json', '--output', kept], { env, cwd: dir });
  assert.equal(fs.statSync(kept).mode & 0o777, 0o640);
});
