'use strict';

process.env.ZN_STATS = 'off';

// A tool output nested thousands of levels deep used to overflow the stack when the hook printed its answer
// (exit 2, the output already in the conversation). Now what is nested deeper than MAX_OUTPUT_NEST_DEPTH is
// replaced by a fixed notice, and an answer that still cannot be printed becomes the same notice.

const test = require('node:test');
const assert = require('node:assert/strict');

const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const { MAX_OUTPUT_NEST_DEPTH } = require('../lib/nest-limits');
const fakeEngine = require('./helpers/fake_engine');
const { createFakeVault } = require('./helpers/fake_vault');

const KEY = 'AKIAZZZZEXAMPLE00000'; // fictitious
const NOTICE = /nested too deeply/;

// Built as text, never as an object: a value this deep cannot be handed to JSON.stringify.
function nestedText(depth, leaf) {
  return '{"a":'.repeat(depth) + JSON.stringify(leaf) + '}'.repeat(depth);
}
function postEventText(depth) {
  return '{"session_id":"s","cwd":"/","hook_event_name":"PostToolUse","tool_name":"Bash","tool_input":{"command":"cat f"},"tool_response":' +
    nestedText(depth, 'export AWS_ACCESS_KEY_ID=' + KEY) + '}';
}

async function viaMain(text) {
  const out = [];
  const err = [];
  const w = process.stdout.write;
  const we = process.stderr.write;
  const code = process.exitCode;
  process.stdout.write = (chunk) => { out.push(String(chunk)); return true; };
  process.stderr.write = (chunk) => { err.push(String(chunk)); return true; };
  let exit;
  try {
    process.exitCode = 0;
    await runner.main(['claude-code'], async () => text);
    exit = process.exitCode;
  } finally {
    process.stdout.write = w;
    process.stderr.write = we;
    process.exitCode = code;
  }
  return { out: out.join(''), err: err.join(''), exit };
}

test('a result nested 5,000 levels with a key at the leaf: exit 0, the notice in place of it, no key on stdout', async () => {
  const r = await viaMain(postEventText(5000));
  assert.equal(r.exit, 0, r.err);
  assert.ok(!r.out.includes(KEY));
  assert.match(r.out, NOTICE);
  assert.ok(!/Maximum call stack/.test(r.err));
  const parsed = JSON.parse(r.out.length < 100000 ? r.out : '{}');
  assert.equal(parsed.hookSpecificOutput.hookEventName, 'PostToolUse');
});

test('a result nested 200 levels with a key at the leaf is redacted as before', async () => {
  const r = await viaMain(postEventText(200));
  assert.equal(r.exit, 0, r.err);
  assert.ok(!r.out.includes(KEY));
  assert.match(r.out, /__ZN_/);
  assert.doesNotMatch(r.out, NOTICE);
});

test('the limit is exact: MAX_OUTPUT_NEST_DEPTH levels pass whole, one more is cut', () => {
  const make = (n) => JSON.parse(nestedText(n, 'x')); // n levels of containers
  const ok = runner.capNesting(make(MAX_OUTPUT_NEST_DEPTH));
  assert.equal(ok.cut, 0);
  const over = runner.capNesting(make(MAX_OUTPUT_NEST_DEPTH + 1));
  assert.equal(over.cut, 1);
  assert.equal(JSON.stringify(over.value).includes('nested too deeply'), true);
});

test('capNesting copes with arrays, __proto__ keys and a value a million levels deep', () => {
  const arr = runner.capNesting([[['x']]], 2);
  assert.deepEqual(arr.value[0][0], '[zn: output withheld because it is nested too deeply to check for secrets]');
  const proto = runner.capNesting(JSON.parse('{"__proto__":{"b":{"c":1}}}'), 2);
  assert.equal(proto.cut, 1);
  assert.equal(Object.getPrototypeOf(proto.value), Object.prototype);
  const root = [];
  let cur = root;
  for (let i = 0; i < 1000000; i += 1) { const n = []; cur.push(n); cur = n; }
  cur.push('leaf');
  const r = runner.capNesting(root);
  assert.ok(r.cut >= 1);
});

test('the answer for a deep result is withheld even when the engine fails (fail closed shape is capped too)', async () => {
  const broken = { ...fakeEngine, tokenize: async () => { throw new Error('boom'); }, tokenizeWith: async () => { throw new Error('boom'); } };
  const deep = JSON.parse(postEventText(5000));
  const r = await runner.handle(getAdapter('claude-code'), deep, { engine: broken, vault: createFakeVault(), failMode: 'closed' });
  assert.equal(r.decision.decision, 'allow');
  let leaks = false;
  try { leaks = JSON.stringify(r.output).includes(KEY); } catch (e) { assert.fail('the answer cannot be printed: ' + e.message); }
  assert.equal(leaks, false);
});

test('a tool call whose arguments nest 5,000 levels is still refused as nested too deeply', async () => {
  const text = '{"session_id":"s","cwd":"/","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls","extra":' + nestedText(5000, 'x') + '}}';
  const r = await viaMain(text);
  assert.ok(!/Maximum call stack/.test(r.err + r.out));
  assert.match(r.out + r.err, /nested too deeply/);
  assert.ok(/"deny"/.test(r.out) || r.exit === 2);
});

// Forces the parser to overflow its stack for the event, on any platform and stack size.
async function viaMainParseOverflow(text) {
  const real = JSON.parse;
  JSON.parse = function (s, ...rest) {
    if (typeof s === 'string' && s === text) throw new RangeError('Maximum call stack size exceeded');
    return real.call(this, s, ...rest);
  };
  try { return await viaMain(text); } finally { JSON.parse = real; }
}

test('a post-tool event the parser cannot read for its depth: exit 0 and the notice, not exit 2', async () => {
  const text = postEventText(50);
  const r = await viaMainParseOverflow(text);
  assert.equal(r.exit, 0, r.err);
  assert.match(r.out, NOTICE);
  assert.ok(!r.out.includes(KEY));
});

test('a pre-tool event the parser cannot read for its depth is refused without the reinstall hint', async () => {
  const text = '{"session_id":"s","cwd":"/","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}';
  const r = await viaMainParseOverflow(text);
  assert.equal(r.exit, 2);
  assert.match(r.err, /nested too deeply to check/);
  assert.doesNotMatch(r.err, /If it happens again|hooks install/);
});

test('stats.withheld counts characters only; the values cut for nesting are in stats.withheldValues', async () => {
  const deep = JSON.parse(postEventText(5000));
  const r = await runner.handle(getAdapter('claude-code'), deep, { engine: fakeEngine, vault: createFakeVault(), failMode: 'closed' });
  const stats = r.decision.stats || {};
  assert.equal(stats.withheld, undefined);
  assert.ok(stats.withheldValues >= 1);
});

test('an answer that cannot be printed, for an event that is not post-tool, is refused without the reinstall hint', async () => {
  const text = '{"session_id":"s","cwd":"/","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"rm -rf /"}}';
  const real = JSON.stringify;
  let thrown = false;
  JSON.stringify = function (v, ...rest) {
    if (!thrown && v && typeof v === 'object' && v.hookSpecificOutput) { thrown = true; throw new RangeError('Maximum call stack size exceeded'); }
    return real.call(this, v, ...rest);
  };
  let r;
  try { r = await viaMain(text); } finally { JSON.stringify = real; }
  assert.ok(thrown, 'the answer was never printed through JSON.stringify');
  assert.equal(r.exit, 2);
  assert.match(r.err, /nested too deeply to check/);
  assert.doesNotMatch(r.err, /If it happens again|hooks install/);
});

test('ZCode gets the withheld stats for a nesting reason too, and the plain notice for a timeout', () => {
  const text = postEventText(10);
  const w = process.stdout.write;
  const code = process.exitCode;
  const adapter = getAdapter('zcode');
  const seen = [];
  const respond = adapter.respond;
  adapter.respond = function (d) { seen.push(d.stats); return respond.call(this, d); };
  process.stdout.write = () => true;
  try {
    runner.oversizeEventForTest('zcode', adapter, text, 'it is nested too deeply to check');
    runner.oversizeEventForTest('zcode', adapter, text, 'the check did not finish in time');
  } finally { process.stdout.write = w; adapter.respond = respond; process.exitCode = code; }
  assert.deepEqual(seen[0], { withheld: true });
  assert.equal(seen[1], undefined);
});

function printWithOverflow(decision) {
  const text = postEventText(10);
  const real = JSON.stringify;
  const w = process.stdout.write;
  const exit = process.exit;
  const code = process.exitCode;
  const out = [];
  let exits = 0;
  JSON.stringify = function (v, ...rest) {
    if (v && typeof v === 'object' && v.marker === 'deep') throw new RangeError('Maximum call stack size exceeded');
    return real.call(this, v, ...rest);
  };
  process.stdout.write = (c, cb) => { out.push(String(c)); if (typeof cb === 'function') cb(); return true; };
  process.exit = () => { exits += 1; };
  try {
    runner.writeAnswer({ output: { marker: 'deep' }, decision }, 'claude-code', getAdapter('claude-code'), text, {});
  } finally { JSON.stringify = real; process.stdout.write = w; process.exit = exit; process.exitCode = code; }
  return { exits, out: out.join('') };
}

test('an abandoned answer too deep to print still leaves the process, after the notice', () => {
  const r = printWithOverflow({ abandoned: true });
  assert.equal(r.exits, 1);
  assert.match(r.out, NOTICE);
});

test('an answer too deep to print that is not abandoned does not leave the process', () => {
  const r = printWithOverflow({});
  assert.equal(r.exits, 0);
  assert.match(r.out, NOTICE);
});
