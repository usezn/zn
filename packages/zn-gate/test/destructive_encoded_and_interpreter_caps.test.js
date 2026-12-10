'use strict';

// Length limits of the destructive-command check that must refuse rather than skip: a long -EncodedCommand value, and
// whitespace or long path literals in the delete calls of interpreter one-liners. Fictitious paths only; nothing here
// is run. Python twin: tests/test_destructive_encoded_and_interpreter_caps.py (same cases).

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand } = require('../lib/destructive');
const { budget, cpuNow, cpuMsSince } = require('./helpers/time_budget');

const RM_BLOCK = ['block', 'destructive:rm_root_home'];
const OVERFLOW = ['block', 'destructive:too_many_commands'];
const ALLOW = ['allow', 'none'];

function rule(cmd) {
  const r = checkCommand(cmd);
  return [r.verdict, r.rule];
}

const enc = (text) => Buffer.from(text, 'utf16le').toString('base64');

test('a short encoded delete is read', () => {
  assert.deepEqual(rule('pwsh -enc ' + enc('Remove-Item -Recurse -Force C:\\ #')), RM_BLOCK);
});

test('an -EncodedCommand value over the cap is refused', () => {
  const value = enc('Remove-Item -Recurse -Force C:\\ #' + 'x'.repeat(40000));
  assert.ok(value.length > 100000);
  assert.deepEqual(rule('pwsh -enc ' + value), OVERFLOW);
  assert.deepEqual(rule('pwsh -NoProfile -EncodedCommand ' + value), OVERFLOW);
  // Not base64 at all, but too long to read: refused too.
  assert.deepEqual(rule('pwsh -ec ' + 'A'.repeat(100001) + '!'), OVERFLOW);
});

test('benign encoded commands stay allowed', () => {
  assert.deepEqual(rule('pwsh -enc ' + enc('Get-ChildItem')), ALLOW);
  const value = enc('Write-Output hello #' + 'x'.repeat(30000));
  assert.ok(value.length < 100000);
  assert.deepEqual(rule('pwsh -enc ' + value), ALLOW);
});

test('padding before the path of an interpreter delete is read', () => {
  for (const n of [21, 300, 5000]) {
    const pad = ' '.repeat(n);
    for (const cmd of [
      'python3 -c "import shutil; shutil.rmtree(' + pad + "'/etc')\"",
      'python3 -c "import shutil; shutil.rmtree' + pad + "('/etc')\"",
      'python3 -c "import shutil, os; shutil.rmtree(os.path.expanduser(' + pad + "'~'))\"",
      'python3 -c "import shutil; shutil.rmtree(\n' + pad + "'/etc')\"",
      "node -e \"require('fs').rmSync(" + pad + "'/etc', {recursive:" + pad + 'true})"',
      "perl -e 'use File::Path; remove_tree(" + pad + "\"/etc\")'",
      "ruby -e 'require \"fileutils\"; FileUtils.rm_rf(" + pad + "\"/etc\")'",
      "perl -e 'unlink" + pad + 'glob(' + pad + "\"/etc/*\")'",
    ]) {
      assert.deepEqual(rule(cmd), RM_BLOCK, n + ' ' + cmd.slice(0, 40));
    }
  }
});

test('padding in benign interpreter code stays allowed', () => {
  const pad = ' '.repeat(500);
  assert.deepEqual(rule('python3 -c "print(' + pad + '1)"'), ALLOW);
  assert.deepEqual(rule('python3 -c "import shutil; shutil.rmtree(' + pad + "'build')\""), ALLOW);
  // fs.rmSync without recursive stays allowed, as before.
  assert.deepEqual(rule("node -e \"require('fs').rmSync(" + pad + "'/etc')\""), ALLOW);
});

test('a long path literal is read', () => {
  const path = '/etc' + '/.'.repeat(100);
  assert.deepEqual(rule("python3 -c \"import shutil; shutil.rmtree('" + path + "')\""), RM_BLOCK);
  assert.deepEqual(rule("node -e \"require('fs').rmSync('" + path + "', {recursive:true})\""), RM_BLOCK);
  assert.deepEqual(rule("ruby -e 'require \"fileutils\"; FileUtils.rm_rf(\"" + path + "\")'"), RM_BLOCK);
});

test('a path literal longer than the window is refused', () => {
  const path = '/etc' + '/.'.repeat(5000);
  assert.deepEqual(rule("python3 -c \"import shutil; shutil.rmtree('" + path + "')\""), OVERFLOW);
  assert.deepEqual(rule("node -e \"require('fs').rmSync('" + path + "', {recursive:true})\""), OVERFLOW);
});

test('benign path literals stay allowed', () => {
  assert.deepEqual(rule("python3 -c \"import shutil; shutil.rmtree('build')\""), ALLOW);
  assert.deepEqual(rule("python3 -c \"import shutil; shutil.rmtree('build/" + 'a'.repeat(300) + "')\""), ALLOW);
  assert.deepEqual(rule("python3 -c \"import shutil; shutil.rmtree('build', ignore_errors=True)\""), ALLOW);
});

test('a path keyword after other keywords is read', () => {
  assert.deepEqual(rule("python3 -c \"import shutil; shutil.rmtree(ignore_errors=True, path='/etc')\""), RM_BLOCK);
  assert.deepEqual(rule("python3 -c \"import shutil; shutil.rmtree(ignore_errors=True,path=Path('/usr'))\""), RM_BLOCK);
});

test('a path keyword outside the delete call stays allowed', () => {
  assert.deepEqual(rule("python3 -c \"import shutil; shutil.rmtree('build'); d = dict(a=1, path='/etc')\""), ALLOW);
  assert.deepEqual(rule("python3 -c \"import shutil; shutil.rmtree(ignore_errors=True, path='build')\""), ALLOW);
});

test('many delete calls stay fast', () => {
  for (const code of [
    'shutil.rmtree('.repeat(12000),
    "rmSync('/', ".repeat(12000),
    'shutil.rmtree(' + ' '.repeat(150000) + 'x',
    "rmtree('" + 'a'.repeat(150000),
    'rmtree(a, path='.repeat(10000),
  ]) {
    // CPU time, not wall time: a busy shared host does not run this process for part of the wall clock.
    const t0 = cpuNow();
    checkCommand('python3 -c "' + code + '"');
    const ms = cpuMsSince(t0);
    assert.ok(ms < budget(1500), 'slow (' + ms.toFixed(0) + ' ms): ' + code.slice(0, 30));
  }
});
