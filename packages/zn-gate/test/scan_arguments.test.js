'use strict';
// `zn-gate scan` audits one path. More than one path, or a --format that is missing or not exactly
// text, json or github, is a usage error (exit 2), like the Python CLI.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const FAKE_AWS = 'AKIA' + 'ZNTESTFAKE' + '000000';

function run(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, 'scan', ...args], {
    encoding: 'utf8',
    env: { ...process.env, ZN_LOCAL_ONLY: 'true' },
    ...opts,
  });
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-scan-args-'));
  fs.mkdirSync(path.join(dir, 'clean'));
  fs.mkdirSync(path.join(dir, 'dirty'));
  fs.writeFileSync(path.join(dir, 'clean', 'a.md'), 'Release notes for the example project.\n');
  fs.writeFileSync(path.join(dir, 'clean', 'b.md'), 'Another note for the example project.\n');
  fs.writeFileSync(path.join(dir, 'dirty', 'c.md'), `key ${FAKE_AWS}\n`);
  return dir;
}

test('two paths with findings only in the second exit 2 and read nothing', () => {
  const dir = fixture();
  try {
    const r = run(['clean', 'dirty'], { cwd: dir });
    assert.strictEqual(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /one file or folder/);
    assert.strictEqual(r.stdout, '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a simulated shell glob (several files) exits 2', () => {
  const dir = fixture();
  try {
    const r = run([path.join(dir, 'clean', 'a.md'), path.join(dir, 'clean', 'b.md'), path.join(dir, 'dirty', 'c.md')]);
    assert.strictEqual(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /3 were given/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a folder and a file exit 2, with and without --format json', () => {
  const dir = fixture();
  try {
    assert.strictEqual(run(['clean', path.join('dirty', 'c.md')], { cwd: dir }).status, 2);
    const j = run(['--format', 'json', 'clean', path.join('dirty', 'c.md')], { cwd: dir });
    assert.strictEqual(j.status, 2);
    assert.strictEqual(j.stdout, '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('paths after -- are counted too', () => {
  const dir = fixture();
  try {
    assert.strictEqual(run(['--', 'clean', 'dirty'], { cwd: dir }).status, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('one path still works: findings exit 1, clean exits 0, JSON lists the files', () => {
  const dir = fixture();
  try {
    assert.strictEqual(run(['dirty'], { cwd: dir }).status, 1);
    const ok = run(['clean', '--format', 'json'], { cwd: dir });
    assert.strictEqual(ok.status, 0, ok.stdout + ok.stderr);
    assert.strictEqual(JSON.parse(ok.stdout).total_files, 2);
    assert.strictEqual(run([path.join('clean', 'a.md'), '--include', '.md', '--exclude', 'x'], { cwd: dir }).status, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a set -e script stops at a scan with several paths', { skip: process.platform === 'win32' }, () => {
  const dir = fixture();
  try {
    const script = `set -e\nnode "${CLI}" scan clean/*.md dirty/*.md\necho PASSED\n`;
    const r = spawnSync('sh', ['-c', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, ZN_LOCAL_ONLY: 'true' } });
    assert.strictEqual(r.status, 2, r.stdout + r.stderr);
    assert.ok(!r.stdout.includes('PASSED'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--format without a value exits 2', () => {
  const dir = fixture();
  try {
    for (const args of [['clean', '--format'], ['--format', 'clean'], ['clean', '--format', '--code'], ['clean', '--format=']]) {
      const r = run(args, { cwd: dir });
      assert.strictEqual(r.status, 2, args.join(' ') + '\n' + r.stdout + r.stderr);
      assert.match(r.stderr, /--format/);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--format must match exactly: JSON in capitals exits 2, json works', () => {
  const dir = fixture();
  try {
    for (const v of ['JSON', 'Text', 'GitHub', 'sarif']) {
      const r = run(['clean', '--format', v], { cwd: dir });
      assert.strictEqual(r.status, 2, v + '\n' + r.stdout + r.stderr);
      assert.match(r.stderr, /unknown --format/);
    }
    for (const v of ['text', 'json', 'github']) assert.strictEqual(run(['clean', '--format', v], { cwd: dir }).status, 0, v);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
