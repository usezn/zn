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

  test(name + ': the deadline passes while the text is scanned: the output is withheld, not passed on', async () => {
    const slow = { ...fakeEngine, scanAsync: async (text, ctx) => { await new Promise((resolve) => setTimeout(resolve, 1000)); return fakeEngine.scan(text, ctx); } };
    const r = await handle(name, a.event('x ' + LAST_KEY), { engine: slow, postDeadlineMs: 100 });
    assert.equal(r.decision.decision, 'allow');
    assert.equal(r.decision.abandoned, true);
    assert.ok(!JSON.stringify(r.output).includes(LAST_KEY));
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

// Text that takes longer to scan than plain text counts as more characters, so the scan ends in time whatever the text is.
const MIB = 1024 * 1024;
const fillTo = (unit, size) => unit.repeat(Math.floor(size / unit.length));
const WRITTEN = JSON.stringify({ at: 'worker', msg: '\u001b[32mok\u001b[0m request done\nnext\tpart' }) + '\n';
const REAL = '\u001b[32m' + JSON.stringify({ at: 'worker', msg: 'request done\nnext\tpart' }) + '\u001b[0m\n';
const MADE_UP = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'; // fictitious
const END = JSON.stringify({ msg: 'x\n' + MADE_UP }) + '\n';
const realEngine = () => require('../lib/scrub/engine');
const withEngine = (text, engine = realEngine()) => handle('claude-code', AGENTS['claude-code'].event(text), { engine });
const seenOf = (r) => AGENTS['claude-code'].seen(r.output);

function isMasked(r) {
  assert.equal(r.decision.stats.withheld, undefined);
  assert.ok(!r.decision.abandoned);
  assert.ok(!JSON.stringify(r.output).includes(MADE_UP));
  assert.match(seenOf(r), /__ZN_GITHUB_TOKEN_1__/);
  assert.doesNotMatch(seenOf(r), NOTICE);
}

function isWithheld(r, length) {
  assert.equal(r.decision.decision, 'allow');
  assert.ok(!r.decision.abandoned);
  assert.equal(r.decision.stats.withheld, length);
  assert.ok(!JSON.stringify(r.output).includes(MADE_UP));
  assert.match(seenOf(r), NOTICE);
  assert.ok(r.decision.message.includes(runner.POST_CAP_NOTE));
}

// [name, the text that is repeated, how many terminal escapes start in it]. Each start counts as 12 characters more.
const LOG_LINE = '\u001b[2m10:04:07\u001b[0m \u001b[32mINFO\u001b[0m worker finished \u001b[1msrc/cache.js:12\u001b[0m in 48 ms with status 200, 3 of 7\n';
for (const [name, unit, starts] of [
  ['colored log lines', LOG_LINE, 6],
  ['color codes alone', '\u001b[32m', 1],
  ['a color code and a letter', '\u001b[32ma', 1],
  ['a window title that never ends', '\u001b]0;' + 'x'.repeat(60), 1],
  ['the start of a color code', '\u001b[', 1],
  ['an escape character and a letter', '\u001ba', 1],
  ['one-character color code starts', '\u009b', 1],
  ['escape characters alone', '\u001b', 1],
  ['plain text', 'request finished in 12 ms with status 200\n', 0],
]) {
  test('8 MiB of ' + name + ', also with JSON escapes, ends in time: the most that fits is checked, more is withheld', async () => {
    const timed = async (text) => {
      const t = Date.now();
      const r = await withEngine(text);
      const ms = Date.now() - t;
      assert.ok(ms < budget(4000), 'answered in ' + ms + ' ms');
      return r;
    };
    const tail = ' ' + MADE_UP + '\n';
    const units = (8 * MIB) / (unit.length + 12 * starts);
    const whole = fillTo(unit, 8 * MIB - 20000) + tail;
    const json = 'a\\nb ' + whole;
    isMasked(await timed(unit.repeat(Math.floor(units * 0.98)) + tail));
    if (starts === 0) {
      isMasked(await timed(whole));
      isMasked(await timed(json));
    } else {
      isWithheld(await timed(whole), whole.length);
      isWithheld(await timed(json), json.length);
      isMasked(await timed('a\\nb ' + unit.repeat(Math.floor(units * 0.98 / 4)) + tail));
    }
  });
}

test('4 MiB of a colored build log is checked to the end and its key masked', async () => {
  isMasked(await withEngine(fillTo(LOG_LINE, 4 * MIB) + 'token \u001b[33m' + MADE_UP + '\u001b[0m\n'));
});

for (const [kind, line] of [['written', WRITTEN], ['real', REAL]]) {
  test('text with ' + kind + ' color codes and JSON escapes: over 2 MiB it is withheld with the notice', async () => {
    const text = fillTo(line, 2 * MIB) + line + END;
    assert.ok(text.length > 2 * MIB && text.length < 2.01 * MIB);
    isWithheld(await withEngine(text), text.length);
  });

  test('text with ' + kind + ' color codes and JSON escapes: 1 MiB is checked and the key at its end is masked', async () => {
    isMasked(await withEngine(fillTo(line, MIB) + END));
  });
}

for (const [name, size, line] of [
  ['plain text', 7, 'request finished in 12 ms with status 200\n'],
  ['text with a color code about every 25 characters', 5, '\u001b[32mok\u001b[0m request finished with status 200\n'],
  ['text with color codes that are written out', 5, '\\u001b[32mok\\u001b[0m request finished with status 200\n'],
  ['JSON escapes without color codes', 7, JSON.stringify({ msg: 'request done\nnext\tpart' }) + '\n'],
]) {
  test(size + ' MiB of ' + name + ' is checked to the end', async () => {
    isMasked(await withEngine(fillTo(line, size * MIB) + 'token ' + MADE_UP + '\n'));
  });
}

test('a colored log with invisible characters (some emoji have one) counts one and a half times', async () => {
  const line = LOG_LINE.replace('INFO', '\u2714\ufe0f ok');
  isMasked(await withEngine(fillTo(line, 2.5 * MIB) + ' ' + MADE_UP));
  const text = fillTo(line, 4 * MIB) + ' ' + MADE_UP; // without them 4 MiB fit
  isWithheld(await withEngine(text), text.length);
});

test('a color code with a very long list of numbers counts twice', async () => {
  for (const start of ['\u001b[', '\u009b', '\\u001b[']) {
    const text = fillTo(start + '1'.repeat(200) + '\n', 5 * MIB) + MADE_UP;
    isWithheld(await withEngine(text), text.length);
  }
  // The longest color code a program writes (text and background in full color) does not.
  isMasked(await withEngine(fillTo('\u001b[38;2;255;255;255;48;2;255;255;255m' + 'x'.repeat(80) + '\n', 5 * MIB) + ' ' + MADE_UP));
});

test('a long list of values to mask is not scanned whole when it does not fit: samples of it tell', async () => {
  const sizes = [];
  const engine = { ...realEngine(), scanAsync: (text, ctx) => { sizes.push(text.length); return realEngine().scanAsync(text, ctx); } };
  const cards = '4111 1111 1111 1111 '; // a test number of the card networks
  for (const [text, fits] of [
    ['\u001b[1m' + fillTo(cards, 3 * MIB) + MADE_UP, false],
    [fillTo(cards, 6 * MIB) + MADE_UP, false],
    ['\u001b[1m' + 'x'.repeat(MIB) + ' ' + fillTo('dev@example.com ', 3 * MIB) + MADE_UP, false], // not at its start
    ['\u001b[1m' + fillTo(cards, MIB) + ' ' + MADE_UP, true],
  ]) {
    sizes.length = 0;
    const r = await withEngine(text, engine);
    if (fits) isMasked(r); else isWithheld(r, text.length);
    assert.ok(fits ? Math.max(...sizes) === text.length : Math.max(...sizes) <= PIECES);
  }
});

const SAMPLE = 32 * 1024; // the start of the text; the 32 pieces have a line break between them
const PIECES = SAMPLE + 31;

// The output of an MCP tool: a list of texts.
const mcp = (list, extra) => handle('claude-code', { session_id: 's', cwd: '/', hook_event_name: 'PostToolUse', tool_name: 'mcp__docs__read', tool_input: {}, tool_response: list }, { engine: realEngine(), ...extra });

// Sources for the places of the samples: always the first one, the middle, the last one, and a fixed list. With undefined
// the hook uses its own.
function sources() {
  let seed = 7;
  return [() => 0, () => 0.5, () => 1 - 2 ** -53, () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; }, undefined];
}

/** The real engine, with a list of the texts it scans and of those the vault is asked about. */
function watchedEngine() {
  const engine = realEngine();
  const scanned = [];
  const asked = [];
  return {
    ...engine,
    scanned,
    asked,
    scanAsync: (text, ctx) => { scanned.push(text); return engine.scanAsync(text, ctx); },
    warm: (ctx, texts) => { asked.push(...texts); return engine.warm(ctx, texts); },
  };
}

test('card numbers everywhere except at places known in advance: samples at random places tell', async () => {
  const length = 8 * MIB - 1024;
  // No value in the first 32 KiB, nor in 32 pieces of 1 KiB at equal distances up to the end.
  let text = '\u001b[1m' + 'x'.repeat(33 * 1024) + ' ' + MADE_UP + ' ';
  for (let i = 1; i < 32; i += 1) {
    const at = Math.floor(i * (length - 1024) / 31) - 32;
    text = (text + fillTo('4111 1111 1111 1111 ', at - text.length)).padEnd(at) + 'x'.repeat(Math.min(1088, length - at));
  }
  assert.equal(text.length, length);
  for (const postRandom of sources()) {
    const engine = watchedEngine();
    isWithheld(await handle('claude-code', AGENTS['claude-code'].event(text), { engine, postRandom }), length);
    assert.ok(Math.max(...engine.scanned.map((t) => t.length)) <= PIECES, 'at most the samples were scanned');
    assert.ok(engine.scanned.every((t) => engine.asked.includes(t)), 'the vault was asked about the same samples');
  }
});

test('each piece of a sample comes from its own stretch of the text, up to its end', async () => {
  const text = Array.from({ length: MIB / 8 }, (_, i) => 'n' + String(i).padStart(6, '0') + ' ').join(''); // every piece is unique
  const stretch = text.length / 32;
  for (const [n, postRandom] of sources().entries()) {
    const engine = watchedEngine();
    await handle('claude-code', AGENTS['claude-code'].event(text), { engine, postRandom });
    const start = engine.scanned.find((t) => t.length === SAMPLE);
    assert.equal(start, text.slice(0, SAMPLE));
    const pieces = engine.scanned.find((t) => t.length === PIECES).split('\n');
    assert.deepEqual(pieces.map((p) => p.length), new Array(32).fill(1024));
    const places = pieces.map((p, i) => text.indexOf(p) - i * stretch);
    assert.ok(places.every((at) => at >= 0 && at <= stretch - 1024), places.join(' '));
    if (n === 0) assert.ok(places.every((at) => at === 0));
    if (n === 2) assert.ok(places.every((at) => at >= stretch - 1025), places.join(' '));
    if (n > 2) assert.ok(new Set(places).size > 16, 'not all at the same place');
  }
});

test('e-mail addresses everywhere: samples at random places tell, and the vault is asked about the same samples', async () => {
  const text = '\u001b[1m' + fillTo('dev@example.com ', 5 * MIB) + MADE_UP;
  for (const postRandom of sources()) {
    const engine = watchedEngine();
    isWithheld(await handle('claude-code', AGENTS['claude-code'].event(text), { engine, postRandom }), text.length);
    const samples = engine.scanned.filter((t) => t.length >= SAMPLE);
    assert.ok(samples.length > 0 && samples.every((t) => t.length <= PIECES && engine.asked.includes(t)));
  }
});

// Long numbers that are not values, after one color code. Checking them takes as long as checking values.
const NUMBERS = {
  'groups of 4 digits glued to a long word': '4111 1111 1111 1111 ',
  '15 digits': '411111111111111 ',
  '16 digits with a wrong check digit': '4111 1111 1111 1112 ',
  '16 digits glued to a letter': 'a4111111111111111 ',
  '16 digits with a comma between them': '4111111111111112,',
  '13 digits in each line': '1766400001123\n',
  '10 digits in each line': '1766400001\n',
  '8 digits in each line': '20261222\n',
};
for (const [name, unit] of Object.entries(NUMBERS)) {
  test('long numbers that are not values count too: ' + name, async () => {
    const end = '\n' + MADE_UP;
    const run = (size) => (name.includes('long word') ? 'x'.repeat(size * 0.03) + fillTo(unit, size * 0.97) : fillTo(unit, size));
    for (const [text, fits] of [
      ['\u001b[1m' + run(8 * MIB - 1024) + end, false],
      ['\u001b[1m' + run(4 * MIB) + end, false],
      ['a\\nb \u001b[1m' + run(1.5 * MIB) + end, false], // with a JSON escape
      ['\u001b[1m' + run(1.25 * MIB) + end, true],
    ]) {
      for (const postRandom of fits ? [undefined] : sources()) {
        const r = await handle('claude-code', AGENTS['claude-code'].event(text), { engine: realEngine(), postRandom });
        if (fits) isMasked(r); else isWithheld(r, text.length);
      }
    }
  });
}

test('the times, ports, sizes and hashes of a normal colored log count as any other text', async () => {
  const hash = (i) => require('node:crypto').createHash('sha1').update('made up ' + i).digest('hex');
  let block = '';
  for (let i = 0; i < 200; i += 1) {
    block += '\u001b[2m2026-12-22T10:04:' + String(i % 60).padStart(2, '0') + '.' + (100 + i) + 'Z\u001b[0m \u001b[32mINFO\u001b[0m 192.0.2.' + i + ':' + (40000 + i * 37) +
      ' -> 198.51.100.7:8443 pid=' + (2000 + i * 31) + ' size=' + i * 90211 + ' at=' + (1766400000 + i) + ' commit \u001b[33m' + hash(i) + '\u001b[0m took ' + i * 17 + ' ms\n';
  }
  const starts = block.split('\u001b').length - 1;
  // As many blocks as fit when a block counts its characters and 12 more for each start of a color code.
  const n = Math.floor((8 * MIB - 1000) / (block.length + 12 * starts));
  isMasked(await withEngine(block.repeat(n) + MADE_UP));
  const more = block.repeat(n + 1) + MADE_UP;
  isWithheld(await withEngine(more), more.length);
});

test('4.5 MiB of a normal colored log with a few values is checked in full, wherever the samples are taken', async () => {
  const text = (fillTo(LOG_LINE, 64 * 1024 - 100) + 'token ' + MADE_UP + '\n').repeat(72);
  assert.ok(text.length > 4.48 * MIB);
  for (const postRandom of sources()) {
    const engine = watchedEngine();
    isMasked(await handle('claude-code', AGENTS['claude-code'].event(text), { engine, postRandom }));
    assert.equal(Math.max(...engine.scanned.map((t) => t.length)), text.length);
  }
});

test('many short strings: each one counts, so the ones past the limit are withheld', async () => {
  // Under a limit of 1 MiB: a string of 8 letters counts 88, and one of 9 characters with a color code 261.
  const last = 'x'.repeat(200) + ' ' + MADE_UP;
  for (const [short, fit] of [['abcdefgh', 11915], ['\u001b[32mabcd', 4017]]) {
    const r = await mcp([...new Array(12000).fill(short), last], { postScanCap: MIB });
    const out = r.output.hookSpecificOutput.updatedToolOutput;
    assert.equal(out.length, 12001);
    assert.equal(out[fit - 1], short);
    assert.match(out[fit], NOTICE);
    assert.match(out[12000], NOTICE);
    assert.ok(!JSON.stringify(out).includes(MADE_UP));
    assert.equal(r.decision.stats.withheld, (12000 - fit) * short.length + last.length);
    assert.ok(r.decision.message.includes(runner.POST_CAP_NOTE));
  }
  // A listing of 20,000 short colored lines is checked whole.
  const r = await mcp([...new Array(20000).fill('\u001b[32mabcd'), 'token ' + MADE_UP]);
  assert.match(r.output.hookSpecificOutput.updatedToolOutput[20000], /^token __ZN_GITHUB_TOKEN_1__$/);
});

test('many texts of a middle size: the values found in each one count for the next', async () => {
  const cards = '\u001b[1m' + '4111 1111 1111 1111 '.repeat(3000); // 60,000 characters, each number counts as 80 more
  const out = (await mcp([...new Array(60).fill(cards), 'token ' + MADE_UP])).output.hookSpecificOutput.updatedToolOutput;
  assert.match(out[26], /__ZN_CARD_1__/);
  assert.doesNotMatch(out[26], NOTICE);
  assert.match(out[29], NOTICE);
  assert.ok(!JSON.stringify(out).includes(' 1111 1111'));
});

test('an MCP output with more than 100,000 values is withheld whole, at once', async () => {
  const deep = Array.from({ length: 35000 }, () => ({ a: 1, b: 'x' })); // 105,000 values
  for (const list of [new Array(100000).fill('a'), new Array(3000000).fill(1), deep, [{ rows: deep }]]) {
    const t = Date.now();
    const r = await mcp([...list, MADE_UP]);
    const ms = Date.now() - t;
    assert.ok(ms < budget(1000), 'answered in ' + ms + ' ms');
    assert.match(JSON.stringify(r.output.hookSpecificOutput.updatedToolOutput), NOTICE);
    assert.ok(JSON.stringify(r.output).length < 1000);
    assert.ok(r.decision.message.includes(runner.POST_CAP_NOTE));
  }
  const r = await mcp([...new Array(99000).fill(1), 'token ' + MADE_UP]);
  assert.match(r.output.hookSpecificOutput.updatedToolOutput[99000], /^token __ZN_GITHUB_TOKEN_1__$/);
});

test('the strings of one output share the limit, each at its own cost', async () => {
  const both = '\u001b[32m' + 'a\\nb ' + 'x'.repeat(89); // 99 characters, counts (99 + 240 + 12) * 4 = 1,404
  const plain = 'y'.repeat(99); // counts 179
  const ev = AGENTS['claude-code'].event('S');
  const run = async (stdout, stderr, cap) => {
    ev.tool_response = { stdout, stderr: stderr + LAST_KEY };
    return JSON.stringify((await handle('claude-code', ev, { postScanCap: cap })).output);
  };
  assert.equal(both.length, 99);
  // 1,404 of 1,550 are used, so the second string (120 characters with the key, counts 200) does not fit; next to a plain
  // one it does.
  assert.match(await run(both, plain + ' ', 1550), NOTICE);
  assert.doesNotMatch(await run(plain, plain + ' ', 1550), NOTICE);
  assert.doesNotMatch(await run(both, plain + ' ', 1604), NOTICE);
  assert.match(await run(both, plain + ' ', 1603), NOTICE);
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
