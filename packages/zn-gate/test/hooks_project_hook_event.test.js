'use strict';
process.env.ZN_STATS = 'off';

// The project-scope hook command names its event to the runner (ZN_HOOK_EVENT), like the user-scope launcher does.
// Without it a PreToolUse event with a name zn cannot read passed unchecked. Static: the stand-in zn only writes
// what it was given, or runs the runner on a harmless unknown-event payload.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const launcher = require('../lib/agents/launcher');
const { tempDir } = require('./helpers/tmp');

const RUNNER = path.resolve(__dirname, '..', 'lib', 'hooks', 'runner.js');
const skip = { skip: process.platform === 'win32' ? 'POSIX sh guard; the Windows form sets the variable in its own script' : false };

function whichSh() {
  for (const d of String(process.env.PATH || '').split(':')) {
    const f = path.join(d, 'sh');
    if (d && fs.existsSync(f)) return fs.realpathSync(f);
  }
  return '/bin/sh';
}

function mkbin(t, znBody) {
  const root = tempDir(t, 'zn-projevt-');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(whichSh(), path.join(bin, 'sh'));
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  fs.writeFileSync(path.join(bin, 'zn'), '#!' + whichSh() + '\n' + znBody + '\n');
  fs.chmodSync(path.join(bin, 'zn'), 0o755);
  return { root, bin };
}

function runCommand(bin, event, input, extraEnv) {
  const cmd = launcher.projectShCommand('claude-code', event);
  // The whole command goes to an outer shell, as an agent runs it.
  return spawnSync(path.join(bin, 'sh'), ['-c', cmd], { input, encoding: 'utf8', env: { PATH: bin + ':/usr/bin:/bin', ...extraEnv }, cwd: '/' });
}

test('the project command sets ZN_HOOK_EVENT to the event it was installed for', skip, (t) => {
  const { root, bin } = mkbin(t, '');
  fs.writeFileSync(path.join(bin, 'zn'), '#!' + whichSh() + '\nprintf %s "${ZN_HOOK_EVENT-unset}" > ' + path.join(root, 'seen') + '\nexit 0\n');
  for (const event of ['PreToolUse', 'UserPromptSubmit']) {
    // An inherited value from a project environment must not survive.
    runCommand(bin, event, '{}', { ZN_HOOK_EVENT: 'PostToolUse' });
    assert.equal(fs.readFileSync(path.join(root, 'seen'), 'utf8'), event);
  }
});

test('a project command without an event clears an inherited ZN_HOOK_EVENT', skip, (t) => {
  const { root, bin } = mkbin(t, '');
  fs.writeFileSync(path.join(bin, 'zn'), '#!' + whichSh() + '\nprintf %s "${ZN_HOOK_EVENT-unset}" > ' + path.join(root, 'seen') + '\nexit 0\n');
  runCommand(bin, undefined, '{}', { ZN_HOOK_EVENT: 'PreToolUse' });
  assert.equal(fs.readFileSync(path.join(root, 'seen'), 'utf8'), 'unset');
});

test('project scope: an unknown event name on PreToolUse is blocked, not passed', skip, (t) => {
  const { bin } = mkbin(t, '');
  fs.writeFileSync(path.join(bin, 'zn'), '#!' + whichSh() + '\nexec ' + process.execPath + ' ' + RUNNER + ' claude-code\n');
  const home = tempDir(t, 'zn-projevt-home-');
  const payload = JSON.stringify({ hook_event_name: 'PreToolUseV2', cwd: home, tool_name: 'Bash', tool_input: { command: 'echo hi' } });
  const r = runCommand(bin, 'PreToolUse', payload, { HOME: home, USERPROFILE: home });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /sent an event zn does not know, so zn cannot check it and blocked it/);
  // Control: the same payload on a hook that cannot block is still only noted.
  const post = runCommand(bin, 'PostToolUse', payload, { HOME: home, USERPROFILE: home });
  assert.equal(post.status, 0, post.stdout + post.stderr);
});
