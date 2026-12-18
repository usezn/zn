'use strict';

process.env.ZN_STATS = 'off';

// Pins for the shell variable tracking, the nesting limits and the PowerShell executable patterns. Nothing is run: commands are text the policy reads. Fictitious values only.

const test = require('node:test');
const assert = require('node:assert/strict');
const { newScope, applyVariants } = require('../lib/shell-vars');
const limits = require('../lib/nest-limits');
const sq = require('../lib/shell-quote');
const exe = require('../lib/exe');
const copilot = require('../lib/agents/copilot');

/* ------------------------------- shell variables ------------------------------- */

const apply = (s, words, sep = ';', opens = 0, dollars = null) => applyVariants(s, words, sep, opens, dollars);

test('an assignment after a declaration builtin keeps its value in one piece', () => {
  const s = newScope();
  apply(s, ['V=a  b']);
  // The $ of X=$V is at offset 2 of its word. The shell does not split an assignment value, even after `export`.
  const out = apply(s, ['export', 'X=$V'], ';', 0, [[], [2]]);
  assert.deepEqual(out, [['export', 'X=a  b']]);
});

test('declaration flags are skipped, a value with a dash is not a flag', () => {
  const s = newScope();
  apply(s, ['export', 'X=a-b']);
  assert.deepEqual(s.vars.get('X'), ['a-b']);
  apply(s, ['export', '-n', 'Y=2']);
  assert.deepEqual(s.vars.get('Y'), ['2']);
});

test('every combination of the values of two variables is a reading', () => {
  const s = newScope();
  apply(s, ['A=1'], '&&');
  apply(s, ['A=2']);
  apply(s, ['B=3'], '&&');
  apply(s, ['B=4']);
  const lines = apply(s, ['echo', '$A', '$B']).map((r) => r.join(' ')).sort();
  assert.deepEqual(lines, ['echo 1 3', 'echo 1 4', 'echo 2 3', 'echo 2 4']);
});

test('a value that opens a backtick substitution and never closes it is kept as written', () => {
  const s = newScope();
  const out = apply(s, ['X=`curl']);
  assert.deepEqual(out, [['X=`curl']]);
  assert.deepEqual(s.vars.get('X'), ['`curl']);
});

test('a block closed by fi leaves the blocks still open around it', () => {
  const s = newScope();
  apply(s, ['if', 'true']);
  apply(s, ['then', 'if', 'true']);
  apply(s, ['fi']);
  apply(s, ['X=1']); // still inside the outer if: it may not run
  assert.deepEqual(s.vars.get('X'), [null, '1']);
});

test('a command word that is not case does not open a case block', () => {
  const s = newScope();
  apply(s, ['f'], '(');
  apply(s, ['echo', 'a'], ')'); // closes the group
  apply(s, ['X=1']);
  assert.deepEqual(s.vars.get('X'), ['1']);
});

test('esac closes one case: a ) inside the case still left open does not close a group', () => {
  const s = newScope();
  apply(s, ['f'], '(');
  apply(s, ['case', 'x', 'in']);
  apply(s, ['case', 'y', 'in']);
  apply(s, ['esac']);
  apply(s, ['fi']);
  apply(s, ['a'], ')'); // a case pattern end, not the end of the group
  apply(s, ['X=1']);
  assert.deepEqual(s.vars.get('X'), [null, '1']);
});

test('a { group stays open until a } closes it, other command words do not close it', () => {
  const s = newScope();
  apply(s, ['{']);
  apply(s, ['echo', 'a']);
  apply(s, ['X=1']);
  assert.deepEqual(s.vars.get('X'), [null, '1']);
  const t = newScope();
  apply(t, ['{']);
  apply(t, ['}']);
  apply(t, ['X=1']);
  assert.deepEqual(t.vars.get('X'), ['1']);
});

/* ------------------------------- limits and patterns ------------------------------- */

test('the nesting limits have their documented values', () => {
  assert.equal(limits.MAX_NEST_DEPTH, 6);
  assert.equal(limits.MAX_NEST_NODES, 500);
  assert.equal(limits.MAX_OUTPUT_NEST_DEPTH, 256);
});

test('the path scan reads six levels of nesting and refuses the seventh', () => {
  const nest = (n, leaf) => { let o = leaf; for (let i = 0; i < n; i++) o = { a: o }; return o; };
  assert.deepEqual(copilot.pathsOf(nest(6, { path: '/x/y' })), { paths: ['/x/y'], bad: false });
  assert.equal(copilot.pathsOf(nest(7, { path: '/x/y' })).bad, true);
});

test('only the system PowerShell, found from the start of the path, is accepted', (t) => {
  const saved = exe.systemPowerShell;
  t.after(() => { exe.systemPowerShell = saved; });
  exe.systemPowerShell = () => 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  assert.equal(sq.powershellExe('win32'), 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe');
  // A path that only ENDS like the system one (a folder in a user area named after a drive) is not it.
  exe.systemPowerShell = () => 'C:\\Temp\\Evil\\D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  assert.throws(() => sq.powershellExe('win32'), /Windows PowerShell .* was not found/);
});

test('a hook command that names the system folder in lower case is read back', () => {
  const c = 'C:/Windows/system32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -NonInteractive -Command "& \'x\'"';
  assert.equal(sq.windowsCommandScript(c), "& 'x'");
  assert.equal(sq.readableWindowsCommand(c), c);
});
