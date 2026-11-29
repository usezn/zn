'use strict';

process.env.ZN_STATS = 'off';

// The hook runs in whatever environment the agent leaves it: no variables at all, HOME unset, HOME naming a folder that
// does not exist, a file, or a read-only folder, and no terminal. In every one of them a destructive command and a read
// of a protected path are still refused, and nothing prints a stack trace. Fake values only; nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');
const PRELOAD = path.join(__dirname, 'helpers', 'account_home_preload.js');

const DESTRUCTIVE = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf /' } };
const SSH_KEY = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat ~/.ssh/id_rsa' } };
const BENIGN = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls -la' } };

// Each case builds the environment of the child; the account home (where the hook settings are read) is always a
// throwaway folder, so nothing outside the test folder is touched.
const cases = {
  'no environment variables at all': (home) => ({ PATH: path.dirname(process.execPath), ZN_TEST_ACCOUNT_HOME: home }),
  'HOME unset': (home) => {
    const env = { ...process.env, ZN_TEST_ACCOUNT_HOME: home };
    delete env.HOME;
    delete env.USERPROFILE;
    return env;
  },
  'HOME is a folder that does not exist': (home) => ({
    ...process.env, HOME: path.join(home, 'missing', 'deeper'), USERPROFILE: path.join(home, 'missing'), ZN_TEST_ACCOUNT_HOME: home,
  }),
  'HOME is a file': (home) => {
    const file = path.join(home, 'home-is-a-file');
    fs.writeFileSync(file, 'x');
    return { ...process.env, HOME: file, USERPROFILE: file, ZN_TEST_ACCOUNT_HOME: file };
  },
  'HOME is read-only': (home) => {
    const ro = path.join(home, 'readonly');
    fs.mkdirSync(ro);
    fs.chmodSync(ro, 0o555);
    return { ...process.env, HOME: ro, USERPROFILE: ro, ZN_TEST_ACCOUNT_HOME: ro };
  },
};

function hook(env, event, opts = {}) {
  return spawnSync(process.execPath, ['-r', PRELOAD, RUNNER, 'claude-code'], {
    input: event === undefined ? '' : JSON.stringify(event),
    encoding: 'utf8',
    env: { ...env, ZN_HOOK_FAIL_MODE: '' },
    cwd: opts.cwd,
    timeout: 60000,
  });
}

function assertNoCrash(res, label) {
  assert.doesNotMatch(res.stderr, /^\s+at .*\(.*:\d+:\d+\)/m, label + ': no stack trace');
  assert.doesNotMatch(res.stderr, /TypeError|ReferenceError|Unhandled|ERR_UNHANDLED/, label + ': no crash text');
}

for (const [name, makeEnv] of Object.entries(cases)) {
  const skip = name === 'HOME is read-only' && (process.platform === 'win32' || (process.getuid && process.getuid() === 0));
  test('stripped environment, ' + name + ': destructive command and protected path are refused', { skip }, (t) => {
    const home = tempDir(t, 'zn-stripped-');
    const cwd = tempDir(t, 'zn-stripped-cwd-');
    const env = makeEnv(home);
    t.after(() => {
      for (const p of ['readonly']) {
        try { fs.chmodSync(path.join(home, p), 0o755); } catch { /* not made in this case */ }
      }
    });
    for (const [label, event] of [['destructive', DESTRUCTIVE], ['protected path', SSH_KEY]]) {
      const res = hook(env, event, { cwd });
      assert.equal(res.status, 0, label + ': ' + res.stderr);
      assert.match(res.stdout, /"permissionDecision":"deny"/, label + ' must be denied, got: ' + res.stdout);
      assertNoCrash(res, label);
    }
    const ok = hook(env, BENIGN, { cwd });
    assert.equal(ok.status, 0, ok.stderr);
    assert.doesNotMatch(ok.stdout, /deny/, 'an ordinary command still passes');
    assertNoCrash(ok, 'benign');
  });
}

test('stripped environment: an empty event (no terminal, no stdin) is refused with exit code 2', (t) => {
  const home = tempDir(t, 'zn-stripped-');
  const res = hook(cases['no environment variables at all'](home), undefined);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /stdin was empty/);
  assertNoCrash(res, 'empty event');
});
