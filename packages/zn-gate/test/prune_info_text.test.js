'use strict';
// The lines `zn-gate scan` prints for directories it skips by name, as they
// are today: nothing when no directory is skipped, one line per reported
// directory, and nothing at all for names that are skipped silently.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pruneInfo, MARKERS, SILENT } = require('../lib/prune');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');

// A temporary home with a project folder inside. `files` maps a path relative
// to the project to its content; a path ending in '/' is an empty folder.
function withProject(files, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-prune-text-'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(home, 'project');
    fs.mkdirSync(project, { recursive: true });
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(project, rel);
      if (rel.endsWith('/')) { fs.mkdirSync(abs, { recursive: true }); continue; }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
    fn({ home, project });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function scan({ home, project }) {
  const r = spawnSync(process.execPath, [CLI, 'scan', '.'], {
    cwd: project,
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      ZN_HOME: path.join(home, '.zn'),
      ZN_LOCAL_ONLY: 'true',
      NO_COLOR: '1',
    },
  });
  assert.equal(r.error, undefined);
  return r;
}

// The block that lists skipped directories, header first. Directory order
// follows the file system, so the item lines are sorted.
function dirBlock(stdout) {
  const lines = stdout.split('\n');
  const start = lines.findIndex((l) => l.startsWith('Directories not scanned'));
  if (start === -1) return [];
  const items = [];
  for (let i = start + 1; i < lines.length && lines[i] !== ''; i++) items.push(lines[i]);
  return [lines[start], ...items.sort()];
}

const README = '# Example project\n\nPlain notes for the example.\n';

test('nothing to prune prints no directory block', () => withProject({ 'README.md': README, 'docs/guide.md': README }, (p) => {
  const r = scan(p);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(dirBlock(r.stdout), []);
  assert.ok(!r.stdout.includes('Directories not scanned'), r.stdout);
}));

test('one skipped directory prints one line with its reason', () => withProject({
  'README.md': README,
  'dist/notes.md': README,
}, (p) => {
  const r = scan(p);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(dirBlock(r.stdout), [
    'Directories not scanned (1):',
    '  dist (skipped by name: build output)',
  ]);
}));

test('several skipped directories print one line each, with the build file that explains them', () => withProject({
  'README.md': README,
  'Cargo.toml': '[package]\nname = "example"\n',
  'target/notes.md': README,
  'dist/notes.md': README,
  '.venv/notes.md': README,
  'app/go.mod': 'module example.com/app\n',
  'app/vendor/notes.md': README,
}, (p) => {
  assert.ok(MARKERS.target.includes('Cargo.toml') && MARKERS.vendor.includes('go.mod'));
  const r = scan(p);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(dirBlock(r.stdout), [
    'Directories not scanned (4):',
    '  .venv (skipped by name: virtual environment)',
    '  ' + path.join('app', 'vendor') + ' (skipped by name: dependencies next to go.mod)',
    '  dist (skipped by name: build output)',
    '  target (skipped by name: build output next to Cargo.toml)',
  ]);
}));

test('silent names are skipped without a line and are not counted', () => withProject({
  'README.md': README,
  'node_modules/pkg/notes.md': README,
  '.git/notes.md': README,
}, (p) => {
  for (const name of ['node_modules', '.git']) {
    assert.ok(SILENT.has(name), name);
    assert.deepEqual(pruneInfo(name, p.project), { silent: true, reason: 'skipped by name' }, name);
  }
  const r = scan(p);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(dirBlock(r.stdout), []);
  assert.match(r.stdout, /^Files Scanned: 1$/m);
}));

test('a silent name next to a reported one leaves only the reported line', () => withProject({
  'README.md': README,
  'node_modules/pkg/notes.md': README,
  'dist/notes.md': README,
}, (p) => {
  const r = scan(p);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(dirBlock(r.stdout), [
    'Directories not scanned (1):',
    '  dist (skipped by name: build output)',
  ]);
}));
