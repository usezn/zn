'use strict';
process.env.ZN_STATS = 'off';

// projectFileProblem reports why a project config path cannot be used. A folder at the config path is not a file
// (kind notfile). A path with no file is fine unless the caller needs the file to exist (kind missing). A path that
// is not inside the project folder is refused (kind outside). Every case runs in a temporary project folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const { projectFileProblem } = require('../lib/project-file');

test('a folder at the config path gives kind notfile', (t) => {
  const proj = tempDir(t, 'zn-projfile-');
  const file = path.join(proj, '.example', 'settings.json');
  fs.mkdirSync(file, { recursive: true });
  const problem = projectFileProblem(file, proj);
  assert.ok(problem, 'a folder must be refused');
  assert.equal(problem.kind, 'notfile');
  const strict = projectFileProblem(file, proj, { mustExist: true });
  assert.equal(strict && strict.kind, 'notfile');
});

test('a missing file is fine without mustExist and gives kind missing with it', (t) => {
  const proj = tempDir(t, 'zn-projfile-');
  const file = path.join(proj, '.example', 'settings.json');
  assert.equal(projectFileProblem(file, proj), null);
  assert.equal(projectFileProblem(file, proj, {}), null);
  const problem = projectFileProblem(file, proj, { mustExist: true });
  assert.ok(problem, 'a missing file must be refused when it must exist');
  assert.equal(problem.kind, 'missing');
  assert.ok(!fs.existsSync(path.join(proj, '.example')), 'the check must not create anything');
});

test('a regular file inside the project gives no problem', (t) => {
  const proj = tempDir(t, 'zn-projfile-');
  const file = path.join(proj, 'settings.json');
  fs.writeFileSync(file, '{}\n');
  assert.equal(projectFileProblem(file, proj), null);
  assert.equal(projectFileProblem(file, proj, { mustExist: true }), null);
});

test('a path outside the project folder gives kind outside', (t) => {
  const parent = tempDir(t, 'zn-projfile-');
  const proj = path.join(parent, 'project');
  fs.mkdirSync(proj);
  const elsewhere = path.join(parent, 'elsewhere', 'settings.json');
  fs.mkdirSync(path.dirname(elsewhere));
  fs.writeFileSync(elsewhere, '{}\n');
  for (const file of [elsewhere, path.join(proj, '..', 'settings.json'), proj]) {
    const problem = projectFileProblem(file, proj);
    assert.ok(problem, file + ' must be refused');
    assert.equal(problem.kind, 'outside');
    assert.equal(projectFileProblem(file, proj, { mustExist: true }).kind, 'outside');
  }
});
