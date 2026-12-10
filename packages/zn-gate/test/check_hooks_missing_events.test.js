'use strict';

// A hook event added by a newer zn-gate is reported as missing by check, with the command that adds it.
// Fictional agent configs in a temporary HOME; nothing outside it is read or written.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { getAdapter } = require('../lib/agents');
const { listHooks, summaryLine, report } = require('../lib/hooks-list');
const { tempDir } = require('./helpers/tmp');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');
const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const SKIP = { skip: process.platform === 'win32' && 'a Windows install has no sh launcher (its PowerShell hook is covered by the windows tests)' };

function setup(t, id) {
  const home = tempDir(t, 'zn-hooks-miss-home-');
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, ZN_STATS: 'off' };
  const adapter = getAdapter(id);
  const install = () => adapter.install({ scope: 'user', home, env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false });
  install();
  return { home, env, cwd: tempDir(t, 'zn-hooks-miss-cwd-'), install, file: adapter.id === 'claude-code' ? adapter.settingsFile({ home, env }) : adapter.hooksFile({ home, env }) };
}

function drop(file, events) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const e of events) delete data.hooks[e];
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

const list = (s) => listHooks({ home: s.home, env: s.env, cwd: s.cwd });
const cli = (s, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: s.cwd, env: s.env, encoding: 'utf8' });

test('Claude Code: two events removed are reported missing with the fix; a reinstall brings 0 missing', SKIP, (t) => {
  const s = setup(t, 'claude-code');
  const full = list(s);
  assert.equal(full.counts.missing, 0);
  assert.equal(full.counts.stale + full.counts.broken, 0);
  assert.match(summaryLine(full), /^Hooks: \d+ OK, 0 stale, 0 broken\. Run zn-gate check --hooks for details\.$/);
  assert.equal(cli(s, 'check', '--hooks').status, 0);

  drop(s.file, ['ConfigChange', 'InstructionsLoaded']);
  const res = list(s);
  assert.equal(res.counts.missing, 2);
  assert.equal(res.counts.ok, full.counts.ok - 2);
  const missing = res.agents[0].files[0].rows.filter((r) => r.status === 'MISSING').map((r) => r.event).sort();
  assert.deepEqual(missing, ['ConfigChange', 'InstructionsLoaded']);
  const line = summaryLine(res);
  assert.match(line, /, 2 missing\./);
  assert.match(line, /`zn hooks install claude-code`/);
  const out = cli(s, 'check').stdout;
  assert.ok(out.split('\n').includes(line), 'plain check prints the summary line');
  const details = cli(s, 'check', '--hooks');
  assert.equal(details.status, 1, 'missing counts like stale for check --hooks');
  assert.match(details.stdout, /MISSING ConfigChange/);
  assert.match(details.stdout, /Fix: run `zn hooks install claude-code`/);
  assert.match(details.stdout, /2 missing\./);

  s.install();
  const after = list(s);
  assert.equal(after.counts.missing, 0);
  assert.deepEqual(after.counts, full.counts);
  assert.equal(cli(s, 'check', '--hooks').status, 0);
});

for (const id of ['codex', 'cursor']) {
  test(id + ': a removed event is reported missing, a reinstall fixes it', SKIP, (t) => {
    const s = setup(t, id);
    assert.equal(list(s).counts.missing, 0);
    const event = id === 'codex' ? 'Stop' : 'postToolUse';
    drop(s.file, [event]);
    const res = list(s);
    assert.equal(res.counts.missing, 1);
    assert.deepEqual(res.agents[0].files[0].rows.filter((r) => r.status === 'MISSING').map((r) => r.event), [event]);
    assert.match(summaryLine(res), new RegExp('`zn hooks install ' + id + '`'));
    s.install();
    assert.equal(list(s).counts.missing, 0);
  });
}

test('report: no missing hook keeps exit 0 and the old wording', SKIP, (t) => {
  const s = setup(t, 'codex');
  let text = '';
  assert.equal(report(list(s), (x) => { text += x; }), 0);
  assert.match(text, /\d+ OK, 0 stale, 0 broken\./);
});
