'use strict';

// The zn state folder (evidence ledger, stats) follows ZN_HOME, then the current HOME or USERPROFILE, read when it is used
// and not when a file is loaded. A hook that runs under a changed HOME or ZN_HOME must never touch the account's own
// ~/.zn/evidence.jsonl. The first test compares that real file before and after.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
// The account's own folder, taken from the account record before anything here changes HOME.
const REAL_HOME = os.userInfo().homedir;
const REAL_LEDGER = path.join(REAL_HOME, '.zn', 'evidence.jsonl');

const created = [];
after(() => { for (const d of created) fs.rmSync(d, { recursive: true, force: true }); });
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-hermetic-'));
  created.push(d);
  return d;
}

function snapshot(file) {
  try { const st = fs.statSync(file); return { size: st.size, mtimeMs: st.mtimeMs }; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

// Runs one denied tool call through the hook runner in a child process. `late` sets the folder variables after the
// modules were loaded, the way a test that changes HOME in the middle of a run does.
const CHILD = [
  "const path = require('path');",
  "const root = process.env.ZN_TEST_ROOT;",
  "const runner = require(path.join(root, 'lib', 'hooks', 'runner'));",
  "const { getAdapter } = require(path.join(root, 'lib', 'agents'));",
  "if (process.env.ZN_TEST_LATE) { const l = JSON.parse(process.env.ZN_TEST_LATE); for (const k of Object.keys(l)) { if (l[k] === null) delete process.env[k]; else process.env[k] = l[k]; } }",
  "const ev = { session_id: 's', cwd: process.cwd(), hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat ~/.aws/credentials' }, tool_use_id: 't' };",
  "runner.handle(getAdapter('claude-code'), ev, {}).then((r) => { if (r.decision.decision !== 'deny') process.exit(3); }, () => process.exit(4));",
].join('\n');

function runHook(env, late) {
  const base = { ...process.env };
  for (const k of ['ZN_HOME', 'HOME', 'USERPROFILE', 'ZN_TEST_ACCOUNT_HOME', 'NODE_OPTIONS']) delete base[k];
  const cwd = tmp();
  const r = spawnSync(process.execPath, ['-e', CHILD], {
    cwd, encoding: 'utf8',
    env: { ...base, ZN_NO_COMPILE_CACHE: '1', ZN_TEST_ROOT: ROOT, ...env, ...(late ? { ZN_TEST_LATE: JSON.stringify(late) } : {}) },
  });
  assert.equal(r.status, 0, 'child failed: ' + r.stderr);
}

function records(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

test('a hook under a fake HOME and ZN_HOME writes only there, never to the account ledger', () => {
  const before = snapshot(REAL_LEDGER);
  const home = tmp(); const zn = tmp();
  runHook({ HOME: home, USERPROFILE: home, ZN_HOME: zn });
  assert.equal(records(path.join(zn, 'evidence.jsonl')).length, 1);
  assert.ok(!fs.existsSync(path.join(home, '.zn', 'evidence.jsonl')));
  assert.deepEqual(snapshot(REAL_LEDGER), before, 'the account ledger changed');
});

test('ZN_HOME and HOME set after the modules loaded are still honoured', () => {
  const before = snapshot(REAL_LEDGER);
  const home = tmp(); const zn = tmp();
  runHook({}, { HOME: home, USERPROFILE: home, ZN_HOME: zn });
  assert.equal(records(path.join(zn, 'evidence.jsonl')).length, 1);
  assert.deepEqual(snapshot(REAL_LEDGER), before, 'the account ledger changed');
});

test('without ZN_HOME the current HOME decides, also when it changes after load', () => {
  const before = snapshot(REAL_LEDGER);
  const home = tmp(); const late = tmp();
  runHook({ HOME: home, USERPROFILE: home });
  assert.equal(records(path.join(home, '.zn', 'evidence.jsonl')).length, 1);
  runHook({ HOME: home, USERPROFILE: home }, { HOME: late, USERPROFILE: late });
  assert.equal(records(path.join(late, '.zn', 'evidence.jsonl')).length, 1);
  assert.deepEqual(snapshot(REAL_LEDGER), before, 'the account ledger changed');
});
