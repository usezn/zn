'use strict';

process.env.ZN_STATS = 'off';

// How the Copilot adapter reads the options of a task (cwd, env, shell) and which folder a task line is judged in.
// The two helpers are internal, so they are checked through commandScan: the line it reports shows the folder
// (a `cd` before the line) and the environment (an `export` before the line), and `bad` shows a refused shape.
// Values are fictitious.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const copilot = require('../lib/agents/copilot');
const { shQuote } = require('../lib/shell-quote');
const { tempDir } = require('./helpers/tmp');

const task = (options, extra) => ({ task: Object.assign({ label: 'x', type: 'shell', command: 'echo hello', options }, extra) });
const scan = (options, ws) => copilot.commandScan(task(options), ws);
const lines = (r) => r.command.split('\n');

test('a task without options, or with empty options, is judged as written in the workspace', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  for (const options of [undefined, {}]) {
    const r = scan(options, ws);
    assert.equal(r.bad, false, JSON.stringify(options));
    for (const l of lines(r)) {
      assert.ok(!l.startsWith('cd '), l);
      assert.ok(!l.startsWith('export '), l);
    }
    assert.ok(lines(r).includes('echo hello'));
  }
});

test('options that are not an object are refused', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  for (const options of [null, [], 'cwd', 42, true]) {
    assert.equal(scan(options, ws).bad, true, JSON.stringify(options));
  }
});

test('an empty cwd is refused', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  assert.equal(scan({ cwd: '' }, ws).bad, true);
});

test('a cwd that is the workspace adds no cd before the line', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  for (const cwd of ['.', '${workspaceFolder}', '${workspaceFolder}/', ws]) {
    const r = scan({ cwd }, ws);
    assert.equal(r.bad, false, cwd);
    for (const l of lines(r)) assert.ok(!l.startsWith('cd '), cwd + ': ' + l);
  }
});

test('a relative cwd is resolved against the workspace and put before every line', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  const prefix = 'cd ' + shQuote(path.join(ws, 'sub')) + ' && ';
  for (const cwd of ['sub', './sub', '${workspaceFolder}/sub', '${workspaceFolder}/sub/', 'sub/../sub']) {
    const r = scan({ cwd }, ws);
    assert.equal(r.bad, false, cwd);
    for (const l of lines(r)) assert.ok(l.startsWith(prefix), cwd + ': ' + l);
    assert.ok(lines(r).includes(prefix + 'echo hello'), cwd);
  }
});

test('a cwd with a variable other than workspaceFolder, userHome or env:HOME is refused', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  for (const cwd of ['${env:PATH}', '${cwd}/sub', '${workspaceFolderBasename}', '${workspaceFolder}/${file}']) {
    assert.equal(scan({ cwd }, ws).bad, true, cwd);
  }
});

test('${userHome} and ${env:HOME} in a cwd are the HOME folder', (t) => {
  const saved = process.env.HOME;
  t.after(() => { if (saved === undefined) delete process.env.HOME; else process.env.HOME = saved; });
  const home = tempDir(t, 'zn-task-home-');
  process.env.HOME = home;
  const ws = path.join(home, 'project');
  require('fs').mkdirSync(ws);
  const prefix = 'cd ' + shQuote(path.join(ws, 'sub')) + ' && ';
  for (const cwd of ['${userHome}/project/sub', '${env:HOME}/project/sub']) {
    const r = scan({ cwd }, ws);
    assert.equal(r.bad, false, cwd);
    assert.ok(lines(r).includes(prefix + 'echo hello'), cwd);
  }
  // The home folder itself is outside the workspace.
  assert.equal(scan({ cwd: '${userHome}' }, ws).bad, true);
});

test('with a platform override cwd, the scan checks the line in both the base cwd and the override cwd', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  const r = copilot.commandScan(task({ cwd: 'a' }, { linux: { options: { cwd: 'b' } } }), ws);
  assert.equal(r.bad, false);
  const a = 'cd ' + shQuote(path.join(ws, 'a')) + ' && echo hello';
  const b = 'cd ' + shQuote(path.join(ws, 'b')) + ' && echo hello';
  assert.ok(lines(r).includes(a));
  assert.ok(lines(r).includes(b));
});

test('env values that are numbers or booleans are exported as text, an empty env exports nothing', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  const r = scan({ env: { COUNT: 3, ON: true, NAME: 'a b' } }, ws);
  assert.equal(r.bad, false);
  const exp = 'export COUNT=' + shQuote('3') + '; export ON=' + shQuote('true') + '; export NAME=' + shQuote('a b') + '; ';
  assert.ok(lines(r).includes(exp + 'echo hello'), r.command);
  for (const l of lines(r)) assert.ok(l.startsWith(exp), l);

  const empty = scan({ env: {} }, ws);
  assert.equal(empty.bad, false);
  for (const l of lines(empty)) assert.ok(!l.startsWith('export '), l);
});

test('env goes before the cwd on each line', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  const r = scan({ cwd: 'sub', env: { A: '1' } }, ws);
  assert.equal(r.bad, false);
  const want = 'export A=' + shQuote('1') + '; cd ' + shQuote(path.join(ws, 'sub')) + ' && echo hello';
  assert.ok(lines(r).includes(want), r.command);
});

test('env names that are not plain identifiers, and values that are not text, numbers or booleans, are refused', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  const bad = [
    { '1A': 'x' },
    { 'A-B': 'x' },
    { 'A B': 'x' },
    { '': 'x' },
    { A: null },
    { A: [1] },
    { A: { b: 1 } },
    { LD_EXAMPLE: 'x' },
    { dyld_example: 'x' },
    [],
  ];
  for (const env of bad) assert.equal(scan({ env }, ws).bad, true, JSON.stringify(env));
  for (const env of [{ A: 'x' }, { _A1: 'x' }, { lower_case: 'x' }]) assert.equal(scan({ env }, ws).bad, false, JSON.stringify(env));
});

test('a shell block of the wrong shape is refused; an empty one is accepted', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  for (const shell of [null, [], 'bash', { args: [1] }, { executable: 'bash', args: [1] }, { executable: 'bash', args: '-c' }]) {
    assert.equal(scan({ shell }, ws).bad, true, JSON.stringify(shell));
  }
  const r = scan({ shell: {} }, ws);
  assert.equal(r.bad, false);
  assert.ok(lines(r).includes('echo hello'));
});

test('a named shell is put before the line as it is launched', (t) => {
  const ws = tempDir(t, 'zn-task-opts-');
  const r = scan({ shell: { executable: 'bash', args: ['-c'] } }, ws);
  assert.equal(r.bad, false);
  assert.ok(lines(r).includes('echo hello'));
  assert.ok(lines(r).some((l) => l.startsWith(shQuote('bash') + ' ' + shQuote('-c') + ' ')), r.command);
});
