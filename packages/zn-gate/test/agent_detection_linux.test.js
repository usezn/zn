'use strict';
process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const { check, report } = require('../lib/check');

const POSIX = { skip: process.platform === 'win32' && 'the fake agents are #!/bin/sh scripts' };

function machine(t, bins) {
  const home = tempDir(t, 'zn-det-home-');
  const bin = tempDir(t, 'zn-det-bin-');
  const cwd = tempDir(t, 'zn-det-cwd-');
  for (const [name, body] of Object.entries(bins)) fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  return { home, cwd, env: { HOME: home, USERPROFILE: home, PATH: bin + path.delimiter + '/usr/bin:/bin' } };
}

async function run(m) {
  let out = '';
  const res = await check({ home: m.home, env: m.env, cwd: m.cwd });
  report(res, (s) => { out += s; });
  return out;
}

test('a Copilot CLI that never ran (no ~/.copilot) is found by its program and reported as not set up', POSIX, async (t) => {
  const m = machine(t, { copilot: 'echo "GitHub Copilot CLI 1.0.117"' });
  assert.equal(fs.existsSync(path.join(m.home, '.copilot')), false);
  assert.equal(require('../lib/agents/copilot').detect({ home: m.home, env: m.env, cwd: m.cwd }), true);
  const out = await run(m);
  assert.doesNotMatch(out, /GitHub Copilot.*not found on this machine/);
  assert.match(out, /GitHub Copilot.*zn is not set up for this agent/);
});

test('Copilot is still not found with neither the program nor ~/.copilot', POSIX, async (t) => {
  const m = machine(t, {});
  assert.equal(require('../lib/agents/copilot').detect({ home: m.home, env: m.env, cwd: m.cwd }), false);
  assert.match(await run(m), /GitHub Copilot.*not found on this machine/);
});

test('an agent that takes 3 seconds to print its version still gets its version', POSIX, async (t) => {
  const m = machine(t, { gemini: 'sleep 3; echo "0.71.1"' });
  const V = require('../lib/agents/versions');
  const info = V.versionInfo('gemini', { env: m.env, cwd: m.cwd });
  assert.equal(info.found, '0.71.1');
  assert.equal(info.relation, 'newer');
});

test('a version probe that hangs ends at its timeout', POSIX, async (t) => {
  const m = machine(t, { gemini: 'sleep 30' });
  const V = require('../lib/agents/versions');
  const t0 = Date.now();
  const info = V.versionInfo('gemini', { env: m.env, cwd: m.cwd, timeoutMs: 500 });
  assert.equal(info.found, null);
  assert.ok(Date.now() - t0 < 5000);
});

test('zn hooks status points to zn check --hooks', (t) => {
  const home = tempDir(t, 'zn-det-hooks-');
  const cli = path.join(__dirname, '..', 'bin', 'cli.js');
  const r = spawnSync(process.execPath, [cli, 'hooks', 'status'], { env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, ZN_STATS: 'off' }, encoding: 'utf8' });
  assert.equal(r.status, 64);
  assert.match(r.stderr + r.stdout, /usage: zn hooks install\|uninstall/);
  assert.match(r.stderr + r.stdout, /zn check --hooks/);
});

test('check notes that the Cursor CLI (cursor-agent) is not supported yet', POSIX, async (t) => {
  const m = machine(t, { 'cursor-agent': 'echo "2026.11.22"' });
  fs.mkdirSync(path.join(m.home, '.cursor'));
  require('../lib/agents/cursor').install({ home: m.home, env: m.env, scope: 'user' });
  const out = await run(m);
  assert.match(out, /OK Cursor/);
  assert.match(out, /Cursor CLI \(cursor-agent\) is not supported yet/);
});

test('without cursor-agent there is no such note', POSIX, async (t) => {
  const m = machine(t, {});
  fs.mkdirSync(path.join(m.home, '.cursor'));
  require('../lib/agents/cursor').install({ home: m.home, env: m.env, scope: 'user' });
  assert.doesNotMatch(await run(m), /cursor-agent/);
});
