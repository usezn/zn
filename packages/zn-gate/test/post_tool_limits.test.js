'use strict';

process.env.ZN_STATS = 'off';

// The post-tool check has limits (characters, different secret values, a deadline before the agent's hook
// timeout, stdin size). When one is reached the output is not denied (a deny does not withhold it in Claude
// Code, Copilot or OpenCode) and not passed on: the hook replaces what it could not check with a fixed
// notice, for every agent that can take a replacement.

const test = require('node:test');
const assert = require('node:assert/strict');

const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const fakeEngine = require('./helpers/fake_engine');
const { createFakeVault } = require('./helpers/fake_vault');
const { AGENTS } = require('./helpers/post_events');
const { budget } = require('./helpers/time_budget');

const NOTICE = /output withheld because it is too large to check/;
const LAST_KEY = 'AKIAQQQQQQQQQQQQQQQQ'; // fictitious
const key = (i) => 'AKIA' + i.toString(36).toUpperCase().padStart(16, 'A'); // fictitious, all different
const keys = (n) => Array.from({ length: n }, (_, i) => key(i));

function slowVault(ms) {
  const v = createFakeVault();
  const mapToken = v.mapToken.bind(v);
  v.mapToken = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return mapToken(...args);
  };
  return v;
}

function handle(name, raw, extra = {}) {
  return runner.handle(getAdapter(name), raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', ...extra });
}

for (const [name, a] of Object.entries(AGENTS)) {
  test(name + ': 5,000 different keys and one more at the end, slow vault: the last key never reaches the agent', async () => {
    const text = keys(5000).join('\n') + '\n' + LAST_KEY;
    const t = Date.now();
    const r = await handle(name, a.event(text), { vault: slowVault(5) });
    const ms = Date.now() - t;
    assert.ok(ms < budget(5000), 'answered in ' + ms + ' ms');
    assert.equal(r.decision.decision, 'allow');
    assert.ok(r.output, 'the hook answers');
    const everything = JSON.stringify(r.output);
    assert.ok(!everything.includes(LAST_KEY));
    assert.ok(!everything.includes(key(0)));
    assert.match(a.seen(r.output), NOTICE);
    assert.ok(everything.length < 5000, 'the answer is small: ' + everything.length);
    assert.ok(a.shapeKept(r.output));
  });

  test(name + ': the deadline passes while the vault is slow: the output is withheld, not passed on', async () => {
    const text = keys(30).join('\n') + '\n' + LAST_KEY;
    const t = Date.now();
    const r = await handle(name, a.event(text), { vault: slowVault(100), postDeadlineMs: 300 });
    const ms = Date.now() - t;
    assert.ok(ms < budget(2000), 'answered in ' + ms + ' ms');
    assert.equal(r.decision.decision, 'allow');
    assert.equal(r.decision.abandoned, true);
    const everything = JSON.stringify(r.output);
    assert.ok(!everything.includes(LAST_KEY));
    assert.match(a.seen(r.output), NOTICE);
  });

  test(name + ': an output over the character limit is withheld, a small one next to it is kept', async () => {
    const r = await handle(name, a.event('x'.repeat(500) + ' ' + LAST_KEY), { postScanCap: 100 });
    assert.equal(r.decision.decision, 'allow');
    assert.ok(!JSON.stringify(r.output).includes(LAST_KEY));
    assert.match(a.seen(r.output), NOTICE);
  });

  test(name + ': a normal output with a few keys is redacted as before', async () => {
    const r = await handle(name, a.event('a=' + key(1) + ' b=' + key(2)), { vault: slowVault(5) });
    assert.equal(r.decision.decision, 'allow');
    assert.ok(!r.decision.abandoned);
    const seen = a.seen(r.output);
    assert.ok(!seen.includes(key(1)) && !seen.includes(key(2)));
    assert.match(seen, /__ZN_AWS_KEY_1__/);
    assert.match(seen, /__ZN_AWS_KEY_2__/);
    assert.doesNotMatch(seen, NOTICE);
  });

  test(name + ': an event over the stdin limit is answered with the notice', async () => {
    const filler = 'A'.repeat(runner.POST_STDIN_CAP + 10);
    const head = JSON.stringify(a.event('FILLER')).replace('FILLER', () => filler);
    const out = [];
    const write = process.stdout.write;
    process.stdout.write = (chunk) => { out.push(String(chunk)); return true; };
    try {
      await runner.main([name], async () => head);
    } finally {
      process.stdout.write = write;
    }
    assert.equal(out.length, 1);
    assert.match(out[0], NOTICE);
    assert.ok(out[0].length < 2000);
    assert.ok(!out[0].includes('AAAA'));
  });
}

test('an event over the stdin limit that is not a post-tool event is refused', async () => {
  const filler = 'A'.repeat(runner.POST_STDIN_CAP + 10);
  const pre = { session_id: 's', cwd: '/', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: filler } };
  const err = [];
  const write = process.stderr.write;
  const code = process.exitCode;
  process.stderr.write = (chunk) => { err.push(String(chunk)); return true; };
  try {
    await runner.main(['claude-code'], async () => JSON.stringify(pre));
    assert.equal(process.exitCode, 2);
  } finally {
    process.stderr.write = write;
    process.exitCode = code;
  }
  assert.match(err.join(''), /larger than the 32 MiB zn can check/);
  assert.doesNotMatch(err.join(''), /hooks install/);
  assert.match(err.join(''), /Ask for less at once/);
});

for (const [name, pre, nested] of [
  ['claude-code', { session_id: 's', cwd: '/', hook_event_name: 'PreToolUse', tool_name: 'mcp__srv__tool', tool_input: { hook_event_name: 'PostToolUse', data: '' } }, 'PostToolUse'],
  ['codex', { session_id: 's', cwd: '/', hook_event_name: 'PreToolUse', tool_name: 'mcp__srv__tool', tool_input: { hook_event_name: 'PostToolUse', data: '' } }, 'PostToolUse'],
  ['cursor', { hook_event_name: 'preToolUse', cwd: '/', tool_name: 'MCP:tool', tool_input: { hook_event_name: 'postToolUse', data: '' } }, 'postToolUse'],
]) {
  test(name + ': an oversized pre-tool event with the post-tool event name inside its arguments is refused, not answered', async () => {
    pre.tool_input.data = 'A'.repeat(runner.POST_STDIN_CAP + 10);
    const err = [];
    const out = [];
    const write = process.stderr.write;
    const wout = process.stdout.write;
    const code = process.exitCode;
    process.stderr.write = (chunk) => { err.push(String(chunk)); return true; };
    process.stdout.write = (chunk) => { out.push(String(chunk)); return true; };
    try {
      await runner.main([name], async () => JSON.stringify(pre));
      assert.equal(process.exitCode, 2);
    } finally {
      process.stderr.write = write;
      process.stdout.write = wout;
      process.exitCode = code;
    }
    assert.match(err.join(''), /larger than the 32 MiB zn can check/);
    assert.doesNotMatch(err.join(''), /hooks install/);
    assert.match(err.join(''), /Ask for less at once/);
    assert.ok(!out.join('').includes('withheld'));
    assert.ok(!out.join('').includes(nested) || out.join('').includes('deny'));
  });
}

for (const [name, pre] of [
  ['opencode', { hook: 'tool.execute.before', tool: 'bash', cwd: '/', args: { hook: 'tool.execute.after', data: '' } }],
  ['copilot', { sessionId: 's', timestamp: 1792400000000, cwd: '/', toolName: 'bash', toolArgs: { toolResult: 1, data: '' } }],
  ['copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd: '/', tool_name: 'bash', tool_input: { tool_result: 1, data: '' } }],
]) {
  test(name + ': an oversized pre-tool event with a post-tool marker inside its arguments is refused (' + Object.keys(pre)[0] + ')', async () => {
    const arg = pre.args || pre.toolArgs || pre.tool_input;
    arg.data = 'A'.repeat(runner.POST_STDIN_CAP + 10);
    const err = [];
    const out = [];
    const write = process.stderr.write;
    const wout = process.stdout.write;
    const code = process.exitCode;
    process.stderr.write = (chunk) => { err.push(String(chunk)); return true; };
    process.stdout.write = (chunk) => { out.push(String(chunk)); return true; };
    try {
      await runner.main([name], async () => JSON.stringify(pre));
      assert.equal(process.exitCode, 2);
    } finally {
      process.stderr.write = write;
      process.stdout.write = wout;
      process.exitCode = code;
    }
    assert.match(err.join(''), /larger than the 32 MiB zn can check/);
  assert.doesNotMatch(err.join(''), /hooks install/);
  assert.match(err.join(''), /Ask for less at once/);
    assert.ok(!out.join('').includes('withheld'));
  });
}

for (const name of ['opencode', 'copilot']) {
  test(name + ': an oversized post-tool event is still answered with the notice', async () => {
    const big = AGENTS[name].event('A'.repeat(runner.POST_STDIN_CAP + 10));
    const out = [];
    const wout = process.stdout.write;
    const code = process.exitCode;
    process.stdout.write = (chunk) => { out.push(String(chunk)); return true; };
    try {
      await runner.main([name], async () => JSON.stringify(big));
    } finally {
      process.stdout.write = wout;
      process.exitCode = code;
    }
    assert.match(out.join(''), NOTICE);
  });
}

test('the deadline is the agent hook timeout minus five seconds, from each adapter', () => {
  const seconds = { 'claude-code': 15, codex: 30, copilot: 15, cursor: 30, opencode: 20, antigravity: 15 };
  for (const [name, s] of Object.entries(seconds)) {
    assert.equal(getAdapter(name).HOOK_TIMEOUT_S, s, name);
    assert.equal(runner.postDeadlineMs(name), (s - 5) * 1000, name);
  }
  assert.equal(getAdapter('gemini').HOOK_TIMEOUT_MS, 15000);
  assert.equal(runner.postDeadlineMs('gemini'), 10000);
  assert.equal(runner.postDeadlineMs('unknown-agent'), 10000);
  assert.match(getAdapter('opencode').pluginSource({}), /const TIMEOUT_MS = 20000;/);
});

test('the real engine: 5,000 different keys and one more at the end: the last key never reaches Claude Code', async () => {
  const engine = require('../lib/scrub/engine');
  const raw = AGENTS['claude-code'].event(keys(5000).join('\n') + '\n' + LAST_KEY);
  const r = await runner.handle(getAdapter('claude-code'), raw, { engine, vault: slowVault(5), failMode: 'open' });
  assert.ok(!JSON.stringify(r.output).includes(LAST_KEY));
  assert.match(r.output.hookSpecificOutput.updatedToolOutput.stdout, NOTICE);
});

// A text with terminal and JSON escapes is read once for each combination of the two, so it counts four times.
const MIB = 1024 * 1024;
const fillTo = (unit, size) => unit.repeat(Math.floor(size / unit.length));
const WRITTEN = JSON.stringify({ at: 'worker', msg: '\u001b[32mok\u001b[0m request done\nnext\tpart' }) + '\n';
const REAL = '\u001b[32m' + JSON.stringify({ at: 'worker', msg: 'request done\nnext\tpart' }) + '\u001b[0m\n';
const MADE_UP = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'; // fictitious
const END = JSON.stringify({ msg: 'x\n' + MADE_UP }) + '\n';
const withEngine = (text) => handle('claude-code', AGENTS['claude-code'].event(text), { engine: require('../lib/scrub/engine') });

for (const [kind, line] of [['written', WRITTEN], ['real', REAL]]) {
  test('text with ' + kind + ' color codes and JSON escapes: over 2 MiB it is withheld with the notice', async () => {
    const text = fillTo(line, 2 * MIB) + line + END;
    assert.ok(text.length > 2 * MIB && text.length < 2.01 * MIB);
    const r = await withEngine(text);
    assert.equal(r.decision.decision, 'allow');
    assert.ok(!r.decision.abandoned);
    assert.equal(r.decision.stats.withheld, text.length);
    assert.ok(!JSON.stringify(r.output).includes(MADE_UP));
    assert.match(AGENTS['claude-code'].seen(r.output), NOTICE);
    assert.ok(r.decision.message.includes(runner.POST_CAP_NOTE));
  });

  test('text with ' + kind + ' color codes and JSON escapes: under 2 MiB the key at its end is masked', async () => {
    const text = fillTo(line, 2 * MIB - END.length) + END;
    assert.ok(text.length <= 2 * MIB && text.length > 1.99 * MIB);
    const r = await withEngine(text);
    const seen = AGENTS['claude-code'].seen(r.output);
    assert.equal(r.decision.stats.withheld, undefined);
    assert.ok(!JSON.stringify(r.output).includes(MADE_UP));
    assert.match(seen, /__ZN_GITHUB_TOKEN_1__/);
    assert.doesNotMatch(seen, NOTICE);
  });
}

for (const [name, line] of [
  ['plain text', 'request finished in 12 ms with status 200\n'],
  ['color codes without JSON escapes', '\u001b[32mok\u001b[0m request finished with status 200\n'],
  ['color codes that are written out, without other escapes', '\\u001b[32mok\\u001b[0m request finished with status 200\n'],
  ['JSON escapes without color codes', JSON.stringify({ msg: 'request done\nnext\tpart' }) + '\n'],
]) {
  test('7 MiB of ' + name + ' is checked to the end', async () => {
    const r = await withEngine(fillTo(line, 7 * MIB) + 'token ' + MADE_UP + '\n');
    const seen = AGENTS['claude-code'].seen(r.output);
    assert.equal(r.decision.stats.withheld, undefined);
    assert.ok(!r.decision.abandoned);
    assert.ok(!seen.includes(MADE_UP));
    assert.match(seen, /__ZN_GITHUB_TOKEN_1__/);
    assert.doesNotMatch(seen, NOTICE);
  });
}

test('the strings of one output share the limit, each at its own cost', async () => {
  const both = '\u001b[32m' + 'a\\nb ' + 'x'.repeat(89); // 99 characters, counts 396
  const plain = 'y'.repeat(99);
  const ev = AGENTS['claude-code'].event('S');
  const run = async (stdout, stderr, cap) => {
    ev.tool_response = { ...ev.tool_response, stdout, stderr: stderr + LAST_KEY };
    return JSON.stringify((await handle('claude-code', ev, { postScanCap: cap })).output);
  };
  assert.equal(both.length, 99);
  // 396 of 500 are used, so the second string (99 characters and the key) does not fit; next to a plain one it does.
  assert.match(await run(both, plain + ' ', 500), NOTICE);
  assert.doesNotMatch(await run(plain, plain + ' ', 500), NOTICE);
  assert.doesNotMatch(await run(both, plain + ' ', 600), NOTICE);
});

test('the hook knows a terminal escape and a JSON escape by the same patterns as the rules', () => {
  const read = (f) => require('node:fs').readFileSync(require.resolve(f), 'utf8');
  const pattern = (text, name) => text.match(new RegExp('const ' + name + ' = /(.*)/g?;'))[1];
  const hook = read('../lib/hooks/runner');
  assert.equal(pattern(hook, 'TERMINAL_ESCAPE_RE'), pattern(read('../lib/rules'), 'ANSI_HINT_RE'));
  assert.equal('(?<!\\\\)' + pattern(hook, 'JSON_TEXT_ESCAPE_RE').replace('\\\\(', '\\\\+('), pattern(read('../lib/invisible'), 'JSON_ESCAPE_RE'));
});

test('a color code and a long run of backslashes: the cost of the text is found in linear time', async () => {
  const t = Date.now();
  await handle('claude-code', AGENTS['claude-code'].event('\u001b[m' + '\\'.repeat(MIB) + ' '), {});
  const ms = Date.now() - t;
  assert.ok(ms < budget(4000), 'answered in ' + ms + ' ms');
});
