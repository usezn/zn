'use strict';

// testedVersion and foundVersion in lib/agents/versions.js, called directly.
// The agent is a fake #!/bin/sh program written into a temporary folder placed first on PATH.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const V = require('../lib/agents/versions');

const POSIX = { skip: process.platform === 'win32' && 'Windows cannot run the fake #!/bin/sh agent program as an executable' };

// A fake `codex` program whose body is `body`, in a folder put first on PATH.
function fakeAgent(t, body) {
  const bin = tempDir(t, 'zn-found-bin-');
  const home = tempDir(t, 'zn-found-home-');
  const cwd = tempDir(t, 'zn-found-cwd-');
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  const env = { HOME: home, USERPROFILE: home, PATH: bin + path.delimiter + '/usr/bin:/bin' };
  return { env, cwd };
}

test('testedVersion gives the recorded version, or null', () => {
  assert.equal(V.testedVersion('codex'), V.TESTED.codex.tested);
  assert.equal(V.testedVersion('codex'), '0.163.0');
  assert.equal(V.testedVersion('claude-code'), null, 'recorded as null');
  assert.equal(V.testedVersion('no-such-agent'), null, 'unknown id');
  assert.equal(V.testedVersion('toString'), null, 'inherited name is not an entry');
});

test('foundVersion returns the version the fake agent prints', POSIX, (t) => {
  const m = fakeAgent(t, 'echo "codex-cli 0.170.2 (fake build)"');
  assert.equal(V.foundVersion('codex', { env: m.env, cwd: m.cwd }), '0.170.2');
});

test('foundVersion returns null when the agent prints nothing', POSIX, (t) => {
  const m = fakeAgent(t, 'exit 0');
  assert.equal(V.foundVersion('codex', { env: m.env, cwd: m.cwd }), null);
});

test('foundVersion returns null when the agent exits 1, even after printing a version', POSIX, (t) => {
  const m = fakeAgent(t, 'echo 0.170.2; exit 1');
  assert.equal(V.foundVersion('codex', { env: m.env, cwd: m.cwd }), null);
});

test('foundVersion returns null when the agent runs past a 200 ms timeout', POSIX, (t) => {
  const m = fakeAgent(t, 'sleep 5; echo 0.170.2');
  const start = Date.now();
  assert.equal(V.foundVersion('codex', { env: m.env, cwd: m.cwd, timeoutMs: 200 }), null);
  assert.ok(Date.now() - start < 4000, 'the timeout stopped the program');
});

test('foundVersion returns null when the program is missing or the agent has no command', (t) => {
  const home = tempDir(t, 'zn-found-home-');
  const empty = tempDir(t, 'zn-found-empty-');
  const env = { HOME: home, USERPROFILE: home, PATH: empty };
  assert.equal(V.foundVersion('codex', { env, cwd: home }), null);
  assert.equal(V.foundVersion('cursor', { env, cwd: home }), null);
  assert.equal(V.foundVersion('no-such-agent', { env, cwd: home }), null);
});
