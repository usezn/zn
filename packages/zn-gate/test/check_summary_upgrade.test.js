'use strict';

// The hooks summary line comes from the per-agent results that check prints (never a separate scan that can disagree), and a hook
// left in the form of zn-gate 1.16 and earlier (Node.js on the runner directly, no launcher) is reported as needing a reinstall.
// Fictional agent configs in a temporary HOME; nothing outside it is read or written.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { getAdapter } = require('../lib/agents');
const { listHooks, summaryFromResults } = require('../lib/hooks-list');
const { tempDir } = require('./helpers/tmp');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');
const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const SKIP = { skip: process.platform === 'win32' && 'a Windows install has no sh launcher (its PowerShell hook is covered by the windows tests)' };

function setup(t, agents) {
  const home = tempDir(t, 'zn-sumup-home-');
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, ZN_STATS: 'off' };
  for (const id of agents) getAdapter(id).install({ scope: 'user', home, env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false });
  return { home, env, cwd: tempDir(t, 'zn-sumup-cwd-') };
}
const runCheck = (s, args) => spawnSync(process.execPath, [CLI, ...args], { cwd: s.cwd, env: s.env, encoding: 'utf8' });
const summary = (out) => out.split('\n').filter((l) => /^Hooks: /.test(l));

test('summaryFromResults: each agent counts once, from the result check prints', () => {
  const results = [
    { id: 'a', state: 'protected', notes: [] },
    { id: 'b', state: 'protected', notes: [] },
    { id: 'c', state: 'not-protected', notes: [] },
    { id: 'd', state: 'not-set-up', found: true },
    { id: 'e', state: 'not-set-up', found: false },
  ];
  assert.match(summaryFromResults(results, { agents: [{ id: 'b', files: [{ rows: [{ status: 'STALE' }] }] }] }), /^Hooks: 1 OK, 1 stale, 1 broken\. /);
  assert.equal(summaryFromResults([{ id: 'd', state: 'not-set-up' }], { agents: [] }), '');
});

test('summaryFromResults: Windows without Git Bash (check says not protected) is never "0 OK, 6 stale" next to the per-agent lines', () => {
  // Six hook rows that listHooks reads as stale, but the check result for the one agent says the hook could not run.
  const rows = Array.from({ length: 6 }, () => ({ status: 'STALE' }));
  const list = { agents: [{ id: 'claude-code', files: [{ rows }] }] };
  const line = summaryFromResults([{ id: 'claude-code', state: 'not-protected', problem: 'the hook could not be run here: Git Bash was not found', notes: [] }], list);
  assert.equal(line, 'Hooks: 0 OK, 0 stale, 1 broken. Run zn-gate check --hooks for details.');
});

test('summaryFromResults: a protected agent whose installed hook rows are stale or broken counts as such', () => {
  const stale = { agents: [{ id: 'x', files: [{ rows: [{ status: 'OK' }, { status: 'STALE' }] }] }] };
  const broken = { agents: [{ id: 'x', files: [{ rows: [{ status: 'STALE' }, { status: 'BROKEN' }] }] }] };
  const r = [{ id: 'x', state: 'protected', notes: [] }];
  assert.match(summaryFromResults(r, stale), /^Hooks: 0 OK, 1 stale, 0 broken\. /);
  assert.match(summaryFromResults(r, broken), /^Hooks: 0 OK, 0 stale, 1 broken\. /);
});

test('normal install: check prints one summary line with one OK agent', SKIP, (t) => {
  const s = setup(t, ['codex']);
  const out = summary(runCheck(s, ['check']).stdout);
  assert.deepEqual(out, ['Hooks: 1 OK, 0 stale, 0 broken. Run zn-gate check --hooks for details.']);
});

/** Rewrites every zn hook command of the Codex file to the form of zn-gate 1.16 and earlier: node and runner, no launcher. */
function oldForm(s) {
  const file = path.join(s.home, '.codex', 'hooks.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const groups of Object.values(data.hooks)) {
    for (const g of groups) for (const h of g.hooks || []) {
      h.command = "'" + process.execPath + "' '" + RUNNER + "' codex";
      delete h.commandWindows;
    }
  }
  fs.writeFileSync(file, JSON.stringify(data));
}

test('upgrade from the old direct-script form: check says the hook needs a reinstall, in the notes, the summary and --hooks', SKIP, (t) => {
  const s = setup(t, ['codex']);
  oldForm(s);
  const res = runCheck(s, ['check']);
  assert.match(res.stdout, /OK\s+Codex/);
  assert.match(res.stdout, /old form written by zn-gate 1\.16 or earlier.*zn hooks install codex/);
  assert.deepEqual(summary(res.stdout), ['Hooks: 0 OK, 1 stale, 0 broken. Run zn-gate check --hooks for details.']);
  const list = listHooks({ home: s.home, env: s.env, cwd: s.cwd });
  assert.ok(list.counts.stale > 0);
  assert.equal(list.counts.ok, 0);
  const detail = runCheck(s, ['check', '--hooks']);
  assert.match(detail.stdout, /STALE/);
  assert.match(detail.stdout, /zn hooks install codex/);
  assert.equal(detail.status, 1);
});

// init on Windows without Git: the marketplace step fails, so the plugin step is not offered; init names Git for Windows and ends
// with a short summary instead of asking for an install that cannot work.
const { guide, _internal: initInternal } = require('../lib/init-guide');

test('init: the marketplace add fails because Git is missing: no plugin question, a Git hint and a summary', { skip: process.platform === 'win32' }, async (t) => {
  const home = tempDir(t, 'zn-init-nogit-');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const asked = [];
  let out = '';
  const stderr = "Failed to add marketplace: Failed to clone marketplace repository: Command 'git' not found or is in an unsafe location (current directory)";
  const code = await guide({
    home, env: { HOME: home, USERPROFILE: home, PATH: '' }, cwd: tempDir(t, 'zn-init-nogit-cwd-'), claude: path.resolve('/opt/bin/claude'), temporary: false,
    ancestry: () => null, nodeVersion: '22.0.0', hookTimeoutMs: 60000, stdin: { isTTY: true }, write: (x) => { out += x; },
    run: () => ({ ok: false, stderr, timedOut: false }), confirm: async (q) => { asked.push(q); return true; },
  });
  assert.equal(asked.length, 1, 'only the marketplace step was asked: ' + asked.join(' | '));
  assert.doesNotMatch(out.split('Setup did not finish')[0], /install the zn-gate plugin/);
  assert.match(out, /Git for Windows/);
  assert.match(out, /zn hooks install claude-code/);
  assert.match(out, /Setup did not finish: Git is missing/);
  assert.equal(code, 1);
});

test('init: gitMissing recognises the messages of a missing Git and nothing else', () => {
  assert.equal(initInternal.gitMissing("Command 'git' not found or is in an unsafe location"), true);
  assert.equal(initInternal.gitMissing('git: command not found'), true);
  assert.equal(initInternal.gitMissing('network error ENOTFOUND'), false);
  assert.equal(initInternal.gitMissing(''), false);
});
