'use strict';
// The rule for a project config file: only a real file with one link, inside the real project folder, is used.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const { projectFileProblem, assertProjectFile, realOrNull, isInside } = require('../lib/project-file');

function symlinkOrSkip(t, target, file) {
  try {
    fs.symlinkSync(target, file);
    return true;
  } catch (e) {
    t.skip('symlinks are not available here: ' + (e.code || e.message));
    return false;
  }
}

function project(t) {
  const root = tempDir(t, 'zn-projfile-');
  fs.mkdirSync(path.join(root, '.agent'));
  return root;
}

test('a regular file inside the project is usable', (t) => {
  const root = project(t);
  const f = path.join(root, '.agent', 'settings.json');
  fs.writeFileSync(f, '{}');
  assert.equal(projectFileProblem(f, root), null);
  assert.doesNotThrow(() => assertProjectFile(f, root, 'zn init'));
});

test('a missing file and missing folders are fine unless mustExist is set', (t) => {
  const root = project(t);
  assert.equal(projectFileProblem(path.join(root, '.agent', 'new.json'), root), null);
  assert.equal(projectFileProblem(path.join(root, 'nope', 'deeper', 'new.json'), root), null);
  const miss = projectFileProblem(path.join(root, '.agent', 'new.json'), root, { mustExist: true });
  assert.equal(miss.kind, 'missing');
  // ENOTDIR: a part below a regular file cannot exist either
  fs.writeFileSync(path.join(root, 'plain'), 'x');
  assert.equal(projectFileProblem(path.join(root, 'plain', 'x.json'), root, { mustExist: true }).kind, 'notdir');
});

test('the project folder itself and paths outside it are refused', (t) => {
  const root = project(t);
  assert.equal(projectFileProblem(root, root).kind, 'outside');
  assert.equal(projectFileProblem(path.join(root, '..', 'elsewhere.json'), root).kind, 'outside');
  assert.equal(projectFileProblem(path.join(root, '..'), root).kind, 'outside');
});

test('a name that only starts with two dots is inside the project', (t) => {
  const root = project(t);
  fs.mkdirSync(path.join(root, '..cfg'));
  const f = path.join(root, '..cfg', 'settings.json');
  fs.writeFileSync(f, '{}');
  assert.equal(projectFileProblem(f, root), null);
});

test('the project folder that cannot be resolved is refused as unchecked', (t) => {
  const root = tempDir(t, 'zn-projfile-');
  const gone = path.join(root, 'gone');
  const problem = projectFileProblem(path.join(gone, 'a.json'), gone);
  assert.equal(problem.kind, 'unchecked');
});

test('a symbolic link as the file is refused, even to a file inside the project', (t) => {
  const root = project(t);
  fs.writeFileSync(path.join(root, 'real.json'), '{}');
  const f = path.join(root, '.agent', 'settings.json');
  if (!symlinkOrSkip(t, path.join(root, 'real.json'), f)) return;
  const p = projectFileProblem(f, root);
  assert.equal(p.kind, 'link');
  assert.match(p.message, /is a symbolic link/);
});

test('a dangling symbolic link as the file is refused, not treated as missing', (t) => {
  const root = project(t);
  const f = path.join(root, '.agent', 'settings.json');
  if (!symlinkOrSkip(t, path.join(root, 'does-not-exist'), f)) return;
  assert.equal(projectFileProblem(f, root).kind, 'link');
});

test('a linked folder on the way is refused, including one that points inside the project', (t) => {
  const root = project(t);
  const outside = tempDir(t, 'zn-projfile-out-');
  fs.writeFileSync(path.join(outside, 'settings.json'), '{}');
  if (!symlinkOrSkip(t, outside, path.join(root, 'linked'))) return;
  const p = projectFileProblem(path.join(root, 'linked', 'settings.json'), root);
  assert.equal(p.kind, 'link');
  assert.match(p.message, /the folder .* is a symbolic link/);
  fs.mkdirSync(path.join(root, 'real'));
  symlinkOrSkip(t, path.join(root, 'real'), path.join(root, 'alias'));
  assert.equal(projectFileProblem(path.join(root, 'alias', 'x.json'), root).kind, 'link');
});

test('a folder where the file should be is refused as not a file', (t) => {
  const root = project(t);
  fs.mkdirSync(path.join(root, '.agent', 'settings.json'));
  assert.equal(projectFileProblem(path.join(root, '.agent', 'settings.json'), root).kind, 'notfile');
});

test('a named pipe where the file should be is refused as not a file', (t) => {
  if (process.platform === 'win32') return t.skip('no named pipes as files on Windows');
  const root = project(t);
  const f = path.join(root, '.agent', 'settings.json');
  const r = require('child_process').spawnSync('mkfifo', [f]);
  if (r.status !== 0) return t.skip('mkfifo is not available');
  assert.equal(projectFileProblem(f, root).kind, 'notfile');
});

test('a regular file with another hard link is refused', (t) => {
  const root = project(t);
  const other = path.join(root, 'other.json');
  fs.writeFileSync(other, '{}');
  const f = path.join(root, '.agent', 'settings.json');
  try {
    fs.linkSync(other, f);
  } catch (e) {
    return t.skip('hard links are not available here: ' + (e.code || e.message));
  }
  const p = projectFileProblem(f, root);
  assert.equal(p.kind, 'hardlink');
  assert.match(p.message, /more than one hard link/);
});

test('a project folder reached through a link is allowed', (t) => {
  const real = project(t);
  const holder = tempDir(t, 'zn-projfile-hold-');
  const via = path.join(holder, 'via');
  if (!symlinkOrSkip(t, real, via)) return;
  const f = path.join(via, '.agent', 'settings.json');
  fs.writeFileSync(f, '{}');
  assert.equal(projectFileProblem(f, via), null);
});

test('assertProjectFile throws ZN_USAGE with the kind and names the command to run again', (t) => {
  const root = project(t);
  fs.mkdirSync(path.join(root, '.agent', 'settings.json'));
  let err;
  try { assertProjectFile(path.join(root, '.agent', 'settings.json'), root, 'zn init'); } catch (e) { err = e; }
  assert.ok(err, 'must throw');
  assert.equal(err.code, 'ZN_USAGE');
  assert.equal(err.projectFile, 'notfile');
  assert.match(err.message, /did not change anything/);
  assert.match(err.message, /then run `zn init` again\.$/);
  let err2;
  try { assertProjectFile(path.join(root, '..', 'x.json'), root); } catch (e) { err2 = e; }
  assert.equal(err2.projectFile, 'outside');
  assert.match(err2.message, /Replace it with a regular file in the project\.$/);
});

test('realOrNull resolves what exists and returns null for what does not; isInside is a whole-segment check', (t) => {
  const root = project(t);
  assert.equal(realOrNull(path.join(root, 'missing')), null);
  assert.equal(realOrNull(root), fs.realpathSync(root));
  assert.equal(isInside(root, root), true);
  assert.equal(isInside(path.join(root, '..cfg'), root), true);
  assert.equal(isInside(path.join(root, '..'), root), false);
  assert.equal(isInside(path.join(root + '-sibling', 'x'), root), false);
});
