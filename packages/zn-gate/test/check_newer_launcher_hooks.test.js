'use strict';

// A zn hook written by a newer zn-gate, in a launcher form this version does not read, is reported as one with the
// command that rewrites it, instead of "zn is not set up". It reads files only: nothing is run.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { check, report, exitCodeOf, _internal } = require('../lib/check');
const { listHooks } = require('../lib/hooks-list');
const { tempDir } = require('./helpers/tmp');

const { isNewerLauncherCommand } = _internal;

function setup(t) {
  const home = tempDir(t, 'zn-newer-launcher-home-');
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH };
  return { home, env, cwd: tempDir(t, 'zn-newer-launcher-cwd-') };
}

// Claude Code settings with one hook in a form this zn-gate does not know: the launcher, the agent and the event,
// then a flag this version has no parser for.
function writeFutureHook(home) {
  const launcher = path.join(home, '.zn', 'hooks', 'zn-hook-launcher');
  const settings = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: launcher, args: ['claude-code', 'PreToolUse', '--future-form'], timeout: 15, onFailure: 'block' }] }] } };
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify(settings, null, 2));
}

const textOf = (res) => { let s = ''; report(res, (x) => { s += x; }); return s; };
const claudeOf = (res) => res.results.find((r) => r.id === 'claude-code');

test('a hook from a newer zn-gate is reported as newer, not as "not set up"', async (t) => {
  const ctx = setup(t);
  writeFutureHook(ctx.home);
  const res = await check({ ...ctx, live: false, nodeVersion: '22.0.0' });
  const r = claudeOf(res);
  assert.equal(r.state, 'not-set-up');
  assert.equal(r.newer, true);
  const out = textOf(res);
  assert.match(out, /zn hooks from a newer version are installed; run `zn hooks install claude-code` in your own terminal/);
  assert.match(out, /zn hooks from a newer version are installed, so nothing protects your secrets with this version yet/);
  assert.doesNotMatch(out, /zn is not set up for this agent/);
  assert.doesNotMatch(out, /zn is not set up for your agents yet/);
  assert.equal(exitCodeOf(res.results), 1);
});

test('a home with no zn hooks is not reported as newer', async (t) => {
  const ctx = setup(t);
  const res = await check({ ...ctx, live: false, nodeVersion: '22.0.0' });
  assert.equal(claudeOf(res).newer, undefined);
  assert.doesNotMatch(textOf(res), /newer version/);
});

test('check --hooks lists the newer hook as STALE with the command that rewrites it', (t) => {
  const ctx = setup(t);
  writeFutureHook(ctx.home);
  const res = listHooks({ home: ctx.home, env: ctx.env, cwd: ctx.cwd });
  const rows = res.agents.filter((a) => a.id === 'claude-code').flatMap((a) => a.files.flatMap((f) => f.rows));
  assert.ok(rows.some((r) => r.status === 'STALE' && /written by a newer zn-gate/.test(r.reason) && /zn hooks install claude-code/.test(r.reason)), JSON.stringify(rows));
});

test('the launcher names are recognised in the forms zn writes, and not in other commands', () => {
  assert.equal(isNewerLauncherCommand('/home/u/.zn/hooks/zn-hook-launcher claude-code PreToolUse --x'), true);
  assert.equal(isNewerLauncherCommand('/home/u/.zn/hooks/zn-hook-launcher'), true);
  assert.equal(isNewerLauncherCommand("'/home/u/.zn/hooks/zn-hook-claude-code.sh' PreToolUse"), true);
  assert.equal(isNewerLauncherCommand('node /home/u/tools/other.js hook claude-code'), false);
  assert.equal(isNewerLauncherCommand('/home/u/.zn/hooks/zn-hook-launcher-old-notes.txt'), false);
  assert.equal(isNewerLauncherCommand(undefined), false);
});
