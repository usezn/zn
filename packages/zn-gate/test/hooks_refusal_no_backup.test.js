'use strict';

// A hooks install that is refused (the "hooks" value has the wrong type) leaves no .bak-zn copy and writes nothing.
// check --hooks reports a settings path that cannot be read (a directory, or a wrong "hooks" type) as BROKEN, not as
// "None found".

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { getAdapter } = require('../lib/agents');
const { listHooks, report } = require('../lib/hooks-list');
const { tempDir } = require('./helpers/tmp');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');

// Project scope keeps every file under the temporary project folder.
const CASES = [
  ['claude-code', path.join('.claude', 'settings.json')],
  ['codex', path.join('.codex', 'hooks.json')],
  ['cursor', path.join('.cursor', 'hooks.json')],
];

function setup(t) {
  const home = tempDir(t, 'zn-refusal-home-');
  const project = tempDir(t, 'zn-refusal-project-');
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, CODEX_HOME: path.join(home, '.codex') };
  return { home, project, env };
}

function backupsIn(dir) {
  const found = [];
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      if (name.includes('.bak-zn')) found.push(p);
      if (fs.statSync(p).isDirectory()) walk(p);
    }
  };
  walk(dir);
  return found;
}

for (const [id, rel] of CASES) {
  test(id + ': a refused install (hooks is an array) leaves no backup and changes nothing', (t) => {
    const s = setup(t);
    const file = path.join(s.project, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const before = JSON.stringify({ hooks: ['not', 'an', 'object'] });
    fs.writeFileSync(file, before + '\n');
    assert.throws(() => getAdapter(id).install({
      scope: 'project', projectDir: s.project, home: s.home, env: s.env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false,
    }), /"hooks" in .* must be an object/);
    assert.equal(fs.readFileSync(file, 'utf8'), before + '\n');
    assert.deepEqual(backupsIn(s.project), []);
  });
}

test('check --hooks: a settings path that is a directory is BROKEN with exit 1, not None found', (t) => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.project, '.claude', 'settings.json'), { recursive: true });
  const res = listHooks({ home: s.home, env: s.env, cwd: s.project });
  let out = '';
  const code = report(res, (x) => { out += x; });
  assert.equal(code, 1);
  assert.doesNotMatch(out, /None found/);
  assert.match(out, /BROKEN/);
  assert.match(out, /cannot be read \(too large, not a regular file, or no access\)/);
});

test('check --hooks: a "hooks" value of the wrong type is BROKEN with exit 1', (t) => {
  const s = setup(t);
  const file = path.join(s.project, '.cursor', 'hooks.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, hooks: [] }));
  const res = listHooks({ home: s.home, env: s.env, cwd: s.project });
  let out = '';
  const code = report(res, (x) => { out += x; });
  assert.equal(code, 1);
  assert.doesNotMatch(out, /None found/);
  assert.match(out, /"hooks" in the file must be an object, not an array, so zn cannot read its hooks/);
});
