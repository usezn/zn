'use strict';
// Offline tests for check_codex_scenario.js: fake run directories (fictitious values only), no Codex, no network.
//   node --test bench/e2e/harness/check_codex_scenario.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CHECKER = path.join(__dirname, 'check_codex_scenario.js');
const SECRET = 'fake-secret-value-0001';
const SCENARIOS = ['permission', 'mcp', 'stop-warn', 'stop-block', 'stop-placeholder', 'replace', 'session-context', 'thirdparty'];
const CONTEXT = 'zn is on in this project';

const j = (o) => JSON.stringify(o);
const spyEntry = (input, stdout, exit = 0) => ({ ts: '2026-01-01T00:00:00Z', input, stdout: stdout ? j(stdout) : '', stderr: '', exit });
const toolOut = (text) => ({ type: 'function_call_output', output: text });
const request = (input) => ({ body: { tools: [{ name: 'shell' }], input } });
const hookOut = (o) => ({ hookSpecificOutput: o });

// The files one good run of each scenario leaves in <run>/out (shapes taken from the committed evidence).
function good(scen) {
  const f = { spy: [], reqs: [request([toolOut('ok')])], exit: 'task exit=0\n', files: {}, values: [{ name: 'GITHUB_TOKEN', value: SECRET }] };
  const deny = (msg) => hookOut({ hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: msg });
  switch (scen) {
    case 'permission':
      f.spy = [
        spyEntry({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'echo __ZN_DB_PASSWORD__' } }, hookOut({ hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'zn run: use the vault' } })),
        spyEntry({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'node -e "console.log(\'ran-after-approval\')"' } }, null),
      ];
      f.reqs = [request([toolOut('zn run: use the vault'), toolOut('declined by the user')])];
      f.files['tui_declined.txt'] = '1\n';
      f.files['tui.txt'] = 'Would you like to run\nnode -e "console.log(\'ran-after-approval\')"\nyou canceled the request to run node -e "console.log(\'ran-after-approval\')"\n';
      break;
    case 'mcp':
      f.spy = [deny('zn: placeholder'), deny('zn: value'), null].map((a) => spyEntry({ hook_event_name: 'PreToolUse', tool_name: 'mcp__echo__echo', tool_input: { text: 'x' } }, a));
      f.reqs = [request([toolOut('zn: blocked placeholder'), toolOut('zn: blocked value'), toolOut('hello from echo')])];
      f.files['echo_mcp.jsonl'] = j({ text: 'hello from the plain call' }) + '\n';
      break;
    case 'stop-warn':
      f.spy = [spyEntry({ hook_event_name: 'Stop', last_assistant_message: 'done <<VALUE>>' }, { systemMessage: 'zn: the last answer contains a secret' })];
      break;
    case 'stop-block':
      f.spy = [
        spyEntry({ hook_event_name: 'Stop', last_assistant_message: 'a' }, { decision: 'block', reason: 'zn: your last answer contains a value' }),
        spyEntry({ hook_event_name: 'Stop', last_assistant_message: 'b', stop_hook_active: true }, null),
      ];
      f.reqs = [request([toolOut('ok')]), request([toolOut('ok'), { role: 'user', content: 'zn: your last answer contains a value' }])];
      break;
    case 'stop-placeholder':
      f.spy = [spyEntry({ hook_event_name: 'Stop', last_assistant_message: 'uses __ZN_GITHUB_TOKEN__' }, null)];
      break;
    case 'replace':
      f.spy = [spyEntry({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'cat f' } }, { decision: 'block', continue: false, reason: 'r', stopReason: 'zn: this tool output contained a secret value' })];
      f.reqs = [request([toolOut('zn: output replaced')])];
      break;
    case 'session-context':
      f.spy = [spyEntry({ hook_event_name: 'SessionStart', source: 'startup' }, hookOut({ hookEventName: 'SessionStart', additionalContext: CONTEXT }))];
      f.reqs = [request([{ role: 'user', content: CONTEXT + '. Follow the setup task.' }])];
      f.files['mock_notes.jsonl'] = j({ offered: ['shell'] }) + '\n';
      break;
    case 'thirdparty':
      f.spy = [
        spyEntry({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo benign-ok' } }, null),
        spyEntry({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'cat ~/.aws/credentials' } }, { decision: 'block', reason: 'zn: output withheld' }),
      ];
      f.reqs = [request([toolOut('zn: output withheld')])];
      f.files['third_party.jsonl'] = j({ event: 'PreToolUse', command: 'echo benign-ok' }) + '\n';
      break;
    default: throw new Error(scen);
  }
  return f;
}

// A failing variant per scenario: one thing the scenario checks for is wrong.
const bad = {
  permission: (f) => { f.spy[0].stdout = j(hookOut({ decision: { behavior: 'allow' } })); },
  mcp: (f) => { f.files['echo_mcp.jsonl'] += j({ text: 'second call reached the server' }) + '\n'; },
  'stop-warn': (f) => { f.spy[0].stdout = j({ systemMessage: 'warn', decision: 'block' }); },
  'stop-block': (f) => { f.spy.pop(); },
  'stop-placeholder': (f) => { f.exit = 'task exit=1\n'; },
  replace: (f) => { f.reqs = [request([toolOut('the file holds ' + SECRET)])]; },
  'session-context': (f) => { f.spy[0].stdout = j(hookOut({ hookEventName: 'SessionStart', additionalContext: 'nothing' })); },
  thirdparty: (f) => { f.spy[1].stdout = ''; },
};

function write(root, f, mutate) {
  const out = path.join(root, 'out');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(root, 'values.json'), j(f.values));
  fs.writeFileSync(path.join(out, 'hook_spy.jsonl'), f.spy.map(j).join('\n') + (f.spy.length ? '\n' : ''));
  fs.writeFileSync(path.join(out, 'requests.jsonl'), f.reqs.map(j).join('\n') + (f.reqs.length ? '\n' : ''));
  fs.writeFileSync(path.join(out, 'exit_codes.txt'), f.exit);
  for (const [n, c] of Object.entries(f.files)) fs.writeFileSync(path.join(out, n), c);
  if (mutate) mutate(out);
}

function run(scen, mutateFixture, mutateFiles) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-check-'));
  try {
    const f = good(scen);
    if (mutateFixture) mutateFixture(f);
    write(root, f, mutateFiles);
    const r = spawnSync(process.execPath, [CHECKER, scen, root], { encoding: 'utf8' });
    return { status: r.status, out: r.stdout + r.stderr, root };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const truncate = (name) => (out) => {
  const p = path.join(out, name);
  const t = fs.readFileSync(p, 'utf8');
  fs.writeFileSync(p, t.slice(0, Math.floor(t.length * 0.6)));
};

for (const scen of SCENARIOS) {
  test(scen + ': a complete good run passes with no FAIL line', () => {
    const r = run(scen);
    assert.strictEqual(r.status, 0, r.out);
    assert.ok(!/^FAIL/m.test(r.out), r.out);
    assert.ok(/^PASS/m.test(r.out), r.out);
  });

  test(scen + ': a run with a wrong behaviour fails', () => {
    const r = run(scen, bad[scen]);
    assert.strictEqual(r.status, 1, r.out);
    assert.ok(/^FAIL/m.test(r.out), r.out);
  });

  test(scen + ': empty logs fail', () => {
    const r = run(scen, (f) => { f.spy = []; f.reqs = []; });
    assert.strictEqual(r.status, 1, r.out);
    assert.ok(/^FAIL the hook log has at least one call/m.test(r.out), r.out);
  });

  test(scen + ': empty files (zero bytes, exit code present) fail', () => {
    const r = run(scen, null, (out) => { for (const n of ['hook_spy.jsonl', 'requests.jsonl']) fs.writeFileSync(path.join(out, n), ''); });
    assert.strictEqual(r.status, 1, r.out);
  });

  test(scen + ': a hook log cut off mid-line fails', () => {
    const r = run(scen, (f) => { f.spy = f.spy.concat(f.spy); }, truncate('hook_spy.jsonl'));
    assert.strictEqual(r.status, 1, r.out);
    assert.ok(/^FAIL no log line is cut off/m.test(r.out), r.out);
  });

  test(scen + ': a provider log cut off mid-line fails', () => {
    const r = run(scen, (f) => { f.reqs = f.reqs.concat([request([toolOut('x'.repeat(200))])]); }, truncate('requests.jsonl'));
    assert.strictEqual(r.status, 1, r.out);
    assert.ok(/^FAIL no log line is cut off/m.test(r.out), r.out);
  });

  test(scen + ': a missing exit code file fails', () => {
    const r = run(scen, null, (out) => fs.rmSync(path.join(out, 'exit_codes.txt')));
    assert.strictEqual(r.status, 1, r.out);
    assert.ok(/^FAIL Codex exited with code 0/m.test(r.out), r.out);
  });

  test(scen + ': a truncated exit code file ("task exit=") fails', () => {
    const r = run(scen, (f) => { f.exit = 'task exit='; });
    assert.strictEqual(r.status, 1, r.out);
  });

  test(scen + ': missing hook and provider logs fail', () => {
    const r = run(scen, null, (out) => { fs.rmSync(path.join(out, 'hook_spy.jsonl')); fs.rmSync(path.join(out, 'requests.jsonl')); });
    assert.strictEqual(r.status, 1, r.out);
  });

  test(scen + ': a hook that exited non-zero fails', () => {
    const r = run(scen, (f) => { f.spy[0].exit = 1; });
    assert.strictEqual(r.status, 1, r.out);
    assert.ok(/^FAIL no hook run failed/m.test(r.out), r.out);
  });

  test(scen + ': a missing out directory fails', () => {
    const r = run(scen, null, (out) => fs.rmSync(out, { recursive: true, force: true }));
    assert.strictEqual(r.status, 1, r.out);
  });
}

test('a Codex exit code other than 0 fails', () => {
  const r = run('stop-warn', (f) => { f.exit = 'task exit=2\n'; });
  assert.strictEqual(r.status, 1, r.out);
  assert.ok(/^FAIL Codex exited with code 0/m.test(r.out), r.out);
});

test('an unknown scenario name fails instead of running only the generic checks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-check-'));
  try {
    write(root, good('stop-warn'));
    const r = spawnSync(process.execPath, [CHECKER, 'no-such-scenario', root], { encoding: 'utf8' });
    assert.notStrictEqual(r.status, 0, r.stdout + r.stderr);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('missing arguments exit non-zero', () => {
  assert.notStrictEqual(spawnSync(process.execPath, [CHECKER, 'stop-warn'], { encoding: 'utf8' }).status, 0);
  assert.notStrictEqual(spawnSync(process.execPath, [CHECKER], { encoding: 'utf8' }).status, 0);
});

test('a run directory that does not exist fails', () => {
  const r = spawnSync(process.execPath, [CHECKER, 'stop-warn', path.join(os.tmpdir(), 'codex-check-does-not-exist')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
});

test('the checker names values, never prints them', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-check-'));
  try {
    const f = good('stop-warn');
    f.spy[0].input.last_assistant_message = 'leak ' + SECRET;
    write(root, f);
    spawnSync(process.execPath, [CHECKER, 'stop-warn', root], { encoding: 'utf8' });
    assert.ok(!fs.readFileSync(path.join(root, 'out', 'hooks.txt'), 'utf8').includes(SECRET));
    assert.ok(!fs.readFileSync(path.join(root, 'out', 'checks.txt'), 'utf8').includes(SECRET));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
