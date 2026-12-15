'use strict';

// zn-gate check: a Codex config.toml that is there but cannot be parsed is said out loud, not skipped.
// Every config here is made up in a temporary folder; the real Codex folder is never read.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { getAdapter } = require('../lib/agents');
const { check } = require('../lib/check');
const { tempDir } = require('./helpers/tmp');
const { hookTimeoutMs } = require('./helpers/time_budget');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');

function codexHome(t) {
  const home = tempDir(t, 'zn-check-unread-');
  const env = { HOME: home, PATH: process.env.PATH };
  getAdapter('codex').install({ scope: 'user', home, env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false });
  const file = getAdapter('codex').hooksFile({ home, env });
  return { home, env, cwd: tempDir(t, 'zn-check-unread-cwd-'), file, config: path.join(path.dirname(file), 'config.toml') };
}

const codexResult = async (ctx) => (await check({ home: ctx.home, env: ctx.env, cwd: ctx.cwd, hookTimeoutMs: hookTimeoutMs() })).results.find((r) => r.id === 'codex');
const unreadNotes = (r) => (r.notes || []).filter((x) => /could not read .*config\.toml/.test(x));

test('check: a config.toml that is not valid TOML is reported as a note, with its line', async (t) => {
  const ctx = codexHome(t);
  fs.writeFileSync(ctx.config, '[features]\nhooks = true\nbroken = = 1\n');
  const r = await codexResult(ctx);
  assert.equal(r.state, 'protected');
  const notes = unreadNotes(r);
  assert.equal(notes.length, 1, 'said once, although two checks read the file');
  assert.match(notes[0], /not valid TOML \(line 3\)/);
});

test('check: no config.toml, or a valid one, adds no note', async (t) => {
  const ctx = codexHome(t);
  assert.deepEqual(unreadNotes(await codexResult(ctx)), []);
  fs.writeFileSync(ctx.config, 'a = """x\\u0041\\""" y"""\n');
  assert.deepEqual(unreadNotes(await codexResult(ctx)), []);
});

test('check: a config.toml that is a folder is reported as a note', async (t) => {
  const ctx = codexHome(t);
  fs.mkdirSync(ctx.config);
  const notes = unreadNotes(await codexResult(ctx));
  assert.equal(notes.length >= 1, true);
});
