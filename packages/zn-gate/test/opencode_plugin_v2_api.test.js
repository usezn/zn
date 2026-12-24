'use strict';
process.env.ZN_STATS = 'off';

// OpenCode 2.x does not run plugins written for 1.x. The plugin zn writes also exports `{ id, setup(ctx) }`, which
// registers the same checks on the 2.x context (tool hooks and the prompt hook), and `zn-gate check` says so when
// OpenCode 2.x finds a plugin that has no such hooks. The 2.x event shapes are those read on OpenCode 2.6.1.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { tempDir } = require('./helpers/tmp');
const { hookTimeoutMs } = require('./helpers/time_budget');
const opencode = require('../lib/agents/opencode');
const { check, report } = require('../lib/check');

const skip = { skip: process.platform === 'win32' && 'the fake runner and agents are POSIX scripts' };

// A user plugin whose "runner" is a script: it answers with the JSON in ANSWER and writes what it was sent to SEEN.
async function loadPlugin(t, answer) {
  const dir = tempDir(t, 'zn-oc2-');
  const seen = path.join(dir, 'seen.jsonl');
  const runner = path.join(dir, 'runner.js');
  fs.writeFileSync(runner, [
    "const fs = require('fs');",
    "let s = ''; process.stdin.on('data', (c) => { s += c; });",
    "process.stdin.on('end', () => { fs.appendFileSync(" + JSON.stringify(seen) + ", s + '\\n'); process.stdout.write(process.env.ZN_TEST_ANSWER); });",
  ].join('\n'));
  const file = path.join(dir, 'zn-gate.mjs');
  fs.writeFileSync(file, opencode.pluginSource({ scope: 'user', nodePath: process.execPath, runnerPath: runner }));
  const old = process.env.ZN_TEST_ANSWER;
  process.env.ZN_TEST_ANSWER = JSON.stringify(answer);
  t.after(() => { if (old === undefined) delete process.env.ZN_TEST_ANSWER; else process.env.ZN_TEST_ANSWER = old; });
  const mod = await import(pathToFileURL(file).href);
  const sent = () => fs.readFileSync(seen, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { mod, sent, setAnswer: (a) => { process.env.ZN_TEST_ANSWER = JSON.stringify(a); } };
}

// The context OpenCode 2.x gives setup(ctx): hooks are registered by name. `sessions` holds the folder of a session that is not in `directory`.
function fakeContext(directory, sessions = {}) {
  const hooks = {};
  return {
    hooks,
    ctx: {
      location: { directory },
      tool: { hook: async (name, fn) => { hooks['tool.' + name] = fn; return { dispose: async () => {} }; } },
      session: {
        hook: async (name, fn) => { hooks['session.' + name] = fn; return { dispose: async () => {} }; },
        get: async ({ sessionID }) => { const d = sessionID in sessions ? sessions[sessionID] : directory; if (d instanceof Error) throw d; return { id: sessionID, location: { directory: d } }; },
      },
    },
  };
}

test('the plugin exports the 1.x function and a 2.x definition with an id, server and setup', skip, async (t) => {
  const { mod } = await loadPlugin(t, { action: 'none' });
  assert.equal(typeof mod.ZnGate, 'function');
  assert.equal(mod.default.id, 'zn-gate');
  assert.equal(mod.default.server, mod.ZnGate, 'OpenCode 1.18.29 and later runs server');
  assert.equal(typeof mod.default.setup, 'function');
  assert.ok(opencode.pluginSource({ scope: 'user' }).includes(opencode.PLUGIN_V2_MARK));
  assert.ok(opencode.pluginSource({ scope: 'project' }).includes(opencode.PLUGIN_V2_MARK));
});

// Standard error written while fn runs, without printing it.
async function stderrOf(fn) {
  const writes = [];
  const orig = process.stderr.write;
  process.stderr.write = (chunk) => { writes.push(String(chunk)); return true; };
  try {
    await fn();
  } finally {
    process.stderr.write = orig;
  }
  return writes.join('');
}

test('setup fails loud on a context without the 2.x hooks, and refuses tool calls when only the tool hook is there', skip, async (t) => {
  const p = await loadPlugin(t, { action: 'none' });
  const NOT_RUNNING = /zn's checks are not running in OpenCode/;
  const err = await stderrOf(async () => {
    await assert.rejects(p.mod.default.setup({ options: {}, agent: {} }), NOT_RUNNING);
    await assert.rejects(p.mod.default.setup(undefined), NOT_RUNNING);
    await assert.rejects(p.mod.default.setup({ tool: {}, session: { hook: async () => {}, get: async () => {} } }), NOT_RUNNING);
  });
  assert.match(err, NOT_RUNNING);
  assert.match(err, /hooks install opencode/);
  // The tool hook is there but the session hook is not: every tool call is refused with the same message.
  const hooks = {};
  await stderrOf(async () => {
    await assert.rejects(p.mod.default.setup({ tool: { hook: async (n, fn) => { hooks['tool.' + n] = fn; } } }), NOT_RUNNING);
  });
  assert.deepEqual(Object.keys(hooks), ['tool.execute.before']);
  await assert.rejects(hooks['tool.execute.before']({ tool: 'read', sessionID: 's1', input: { path: '/work/a.txt' } }), NOT_RUNNING);
});

test('2.x before: a deny blocks the call with its message, an error fails closed, args replace the input', skip, async (t) => {
  const p = await loadPlugin(t, { action: 'deny', message: 'zn: blocked read of .env' });
  const f = fakeContext('/work');
  await p.mod.default.setup(f.ctx);
  assert.deepEqual(Object.keys(f.hooks).sort(), ['session.prompt', 'tool.execute.after', 'tool.execute.before']);
  const ev = { tool: 'shell', sessionID: 's1', input: { command: 'cat .env' } };
  await assert.rejects(f.hooks['tool.execute.before'](ev), /zn: blocked read of \.env/);
  // The runner is sent the call as the 1.x names it, from the folder of the plugin's location.
  const sent = p.sent()[0];
  assert.equal(sent.hook, 'tool.execute.before');
  assert.equal(sent.tool, 'bash');
  assert.equal(sent.cwd, '/work');
  assert.deepEqual(sent.args, { command: 'cat .env' });

  p.setAnswer({ action: 'error', message: 'timeout' });
  await assert.rejects(f.hooks['tool.execute.before'](ev), /the secret scrubber is not working \(timeout\), so this call was blocked/);
  p.setAnswer({ action: 'bogus' });
  await assert.rejects(f.hooks['tool.execute.before'](ev), /no answer from the zn hook/);

  p.setAnswer({ action: 'args', args: { command: 'zn run -- ls' } });
  const ev2 = { tool: 'shell', sessionID: 's1', input: { command: 'ls', description: 'list' } };
  await f.hooks['tool.execute.before'](ev2);
  assert.deepEqual(ev2.input, { command: 'zn run -- ls', description: 'list' });
  p.setAnswer({ action: 'none' });
  const ev3 = { tool: 'read', sessionID: 's1', input: { path: '/work/a.txt' } };
  await f.hooks['tool.execute.before'](ev3);
  assert.deepEqual(ev3.input, { path: '/work/a.txt' });
  assert.equal(p.sent().pop().tool, 'read');
});

test('2.x before: an execute call the rules would rewrite is blocked, not run unchanged', skip, async (t) => {
  const p = await loadPlugin(t, { action: 'args', args: { command: 'zn run -- ls' } });
  const f = fakeContext('/work');
  await p.mod.default.setup(f.ctx);
  const ev = { tool: 'execute', sessionID: 's1', input: { code: 'ls' } };
  await assert.rejects(f.hooks['tool.execute.before'](ev), /cannot do for this tool, so the call was blocked/);
  assert.deepEqual(ev.input, { code: 'ls' });
});

test('2.x after: scrubbed text replaces the shell output, the content and the preview', skip, async (t) => {
  const p = await loadPlugin(t, { action: 'output', output: 'key __ZN_KEY_1__\n', content: [{ type: 'text', text: 'key __ZN_KEY_1__\n' }], metadata: { preview: 'key __ZN_KEY_1__' } });
  const f = fakeContext('/work');
  await p.mod.default.setup(f.ctx);
  const result = { output: { exitCode: 0, output: 'key FAKEKEY\n' }, content: [{ type: 'text', text: 'key FAKEKEY\n' }], metadata: { preview: 'key FAKEKEY', exit: 0 } };
  const ev = { tool: 'shell', sessionID: 's1', input: { command: 'cat k' }, status: 'completed', result };
  await f.hooks['tool.execute.after'](ev);
  assert.deepEqual(ev.result.output, { exitCode: 0, output: 'key __ZN_KEY_1__\n' });
  assert.deepEqual(ev.result.content, [{ type: 'text', text: 'key __ZN_KEY_1__\n' }]);
  assert.deepEqual(ev.result.metadata, { preview: 'key __ZN_KEY_1__', exit: 0 });
  const sent = p.sent()[0];
  assert.equal(sent.hook, 'tool.execute.after');
  assert.equal(sent.tool, 'bash');
  assert.equal(sent.output, 'key FAKEKEY\n');
  assert.deepEqual(sent.content, [{ type: 'text', text: 'key FAKEKEY\n' }]);

  // A plain string output and a string content.
  p.setAnswer({ action: 'output', output: 'clean', content: [{ type: 'text', text: 'clean' }] });
  const ev2 = { tool: 'read', sessionID: 's1', input: { path: 'x' }, status: 'completed', result: { output: 'dirty', content: 'dirty' } };
  await f.hooks['tool.execute.after'](ev2);
  assert.equal(ev2.result.output, 'clean');
  assert.equal(ev2.result.content, 'clean');

  // No change asked: the result object is left alone.
  p.setAnswer({ action: 'none' });
  const ev3 = { tool: 'shell', sessionID: 's1', input: {}, status: 'completed', result: { output: 'same', content: [] } };
  await f.hooks['tool.execute.after'](ev3);
  assert.deepEqual(ev3.result, { output: 'same', content: [] });
});

test('2.x after: the error text of a failed call is scrubbed too', skip, async (t) => {
  const p = await loadPlugin(t, { action: 'output', output: 'failed: key __ZN_KEY_1__' });
  const f = fakeContext('/work');
  await p.mod.default.setup(f.ctx);
  const ev = { tool: 'shell', sessionID: 's1', input: { command: 'cat k' }, status: 'error', error: { message: 'failed: key FAKEKEY' } };
  await f.hooks['tool.execute.after'](ev);
  assert.equal(ev.error.message, 'failed: key __ZN_KEY_1__');
  const sent = p.sent().pop();
  assert.deepEqual([sent.hook, sent.tool, sent.output], ['tool.execute.after', 'bash', 'failed: key FAKEKEY']);
  // An Error object, a frozen error and a plain string error.
  const ev2 = { tool: 'shell', sessionID: 's1', input: {}, status: 'error', error: new Error('failed: key FAKEKEY') };
  await f.hooks['tool.execute.after'](ev2);
  assert.equal(ev2.error.message, 'failed: key __ZN_KEY_1__');
  const ev3 = { tool: 'shell', sessionID: 's1', input: {}, status: 'error', error: Object.freeze({ name: 'ToolError', message: 'failed: key FAKEKEY' }) };
  await f.hooks['tool.execute.after'](ev3);
  assert.deepEqual(ev3.error, { name: 'ToolError', message: 'failed: key __ZN_KEY_1__' });
  const ev4 = { tool: 'shell', sessionID: 's1', input: {}, status: 'error', error: 'failed: key FAKEKEY' };
  await f.hooks['tool.execute.after'](ev4);
  assert.equal(ev4.error, 'failed: key __ZN_KEY_1__');
  // When the runner fails, the error text is withheld.
  p.setAnswer({ action: 'error', message: 'timeout' });
  const ev5 = { tool: 'shell', sessionID: 's1', input: {}, status: 'error', error: { message: 'failed: key FAKEKEY' } };
  await f.hooks['tool.execute.after'](ev5);
  assert.ok(!JSON.stringify(ev5.error).includes('FAKEKEY'));
  assert.match(ev5.error.message, /output withheld/);
  // A failed call that also has a result: both are sent to the runner.
  p.setAnswer({ action: 'output', output: 'clean' });
  const n = p.sent().length;
  const ev6 = { tool: 'shell', sessionID: 's1', input: {}, status: 'error', error: { message: 'dirty' }, result: { output: 'dirty' } };
  await f.hooks['tool.execute.after'](ev6);
  assert.equal(p.sent().length, n + 2);
  assert.equal(ev6.error.message, 'clean');
  assert.equal(ev6.result.output, 'clean');
  // Nothing to change: the error is left as it was.
  p.setAnswer({ action: 'none' });
  const err = { message: 'plain failure' };
  const ev7 = { tool: 'shell', sessionID: 's1', input: {}, status: 'error', error: err };
  await f.hooks['tool.execute.after'](ev7);
  assert.equal(ev7.error, err);
  assert.equal(err.message, 'plain failure');
});

test('2.x after: when the runner fails, the output the model would see is withheld', skip, async (t) => {
  const p = await loadPlugin(t, { action: 'error', message: 'timeout' });
  const f = fakeContext('/work');
  await p.mod.default.setup(f.ctx);
  const ev = { tool: 'shell', sessionID: 's1', input: {}, status: 'completed', result: { output: { exitCode: 0, output: 'FAKEKEY' }, content: [{ type: 'text', text: 'FAKEKEY' }], metadata: { preview: 'FAKEKEY' } } };
  await f.hooks['tool.execute.after'](ev);
  const text = JSON.stringify(ev.result);
  assert.ok(!text.includes('FAKEKEY'), text);
  assert.match(text, /output withheld/);
  assert.equal(ev.result.output.exitCode, 0);
});

test('2.x prompt: a deny stops the message; an empty prompt is not sent to the runner', skip, async (t) => {
  const p = await loadPlugin(t, { action: 'deny', message: 'zn: secret in the message' });
  const f = fakeContext('/work');
  await p.mod.default.setup(f.ctx);
  await assert.rejects(f.hooks['session.prompt']({ sessionID: 's1', prompt: { text: 'my key is FAKEKEY', files: [] } }), /zn: secret in the message/);
  const sent = p.sent()[0];
  assert.deepEqual([sent.hook, sent.prompt, sent.cwd], ['chat.message', 'my key is FAKEKEY', '/work']);
  const n = p.sent().length;
  await f.hooks['session.prompt']({ sessionID: 's1', prompt: { text: '', files: [] } });
  assert.equal(p.sent().length, n);
  p.setAnswer({ action: 'error', message: 'timeout' });
  await assert.rejects(f.hooks['session.prompt']({ sessionID: 's1', prompt: { text: 'hello', files: [] } }), /so this message was not sent/);
  p.setAnswer({ action: 'none' });
  await f.hooks['session.prompt']({ sessionID: 's1', prompt: { text: 'hello', files: [] } });
});

test('2.x: every event is checked from the folder of its own session, and without one nothing passes', skip, async (t) => {
  const p = await loadPlugin(t, { action: 'none' });
  const f = fakeContext('/plugin', { s1: '/work/one', s2: '/work/two', s3: new Error('gone'), s4: undefined });
  await p.mod.default.setup(f.ctx);
  const all = async (sessionID) => {
    await f.hooks['tool.execute.before']({ tool: 'read', sessionID, input: { path: 'a.txt' } });
    await f.hooks['tool.execute.before']({ tool: 'execute', sessionID, input: { code: 'ls' } });
    await f.hooks['tool.execute.after']({ tool: 'read', sessionID, input: { path: 'a.txt' }, status: 'completed', result: { output: 'text' }, error: { message: 'text' } });
    await f.hooks['session.prompt']({ sessionID, prompt: { text: 'hello', files: [{ uri: 'file:///work/a.txt' }] } });
  };
  await all('s1');
  await all('s2');
  const sent = p.sent();
  assert.deepEqual(sent.map((e) => [e.sessionID, e.cwd]), [...Array(6).fill(['s1', '/work/one']), ...Array(6).fill(['s2', '/work/two'])]);
  for (const sessionID of ['s3', 's4']) {
    await assert.rejects(f.hooks['tool.execute.before']({ tool: 'read', sessionID, input: { path: 'a.txt' } }), /did not say which folder this session works in\), so this call was blocked/);
    await assert.rejects(f.hooks['session.prompt']({ sessionID, prompt: { text: 'hello' } }), /did not say which folder this session works in\), so this message was not sent/);
    const ev = { tool: 'read', sessionID, input: {}, status: 'completed', result: { output: 'FAKEKEY', content: 'FAKEKEY' }, error: { message: 'FAKEKEY' } };
    await f.hooks['tool.execute.after'](ev);
    assert.ok(!JSON.stringify([ev.result, ev.error]).includes('FAKEKEY'));
  }
  assert.equal(p.sent().length, sent.length, 'the runner is not asked without a folder');
});

test('2.x prompt: every attached file is sent to the runner, also without text, and one that is refused stops the message', skip, async (t) => {
  const p = await loadPlugin(t, { action: 'none' });
  const f = fakeContext('/work');
  await p.mod.default.setup(f.ctx);
  const files = [{ uri: 'file:///work/a.txt', name: 'a.txt' }, { uri: 'data:text/plain,b', description: 'the b', mention: { start: 0, end: 1, text: '@' } }];
  await f.hooks['session.prompt']({ sessionID: 's1', prompt: { text: '', files } });
  assert.deepEqual(p.sent().map((e) => [e.hook, e.cwd, e.uri, e.name, e.description]), [['chat.attachment', '/work', 'file:///work/a.txt', 'a.txt', undefined], ['chat.attachment', '/work', 'data:text/plain,b', undefined, 'the b']]);
  p.setAnswer({ action: 'deny', message: 'zn: a file attached to it' });
  await assert.rejects(f.hooks['session.prompt']({ sessionID: 's1', prompt: { text: '', files: [files[0]] } }), /zn: a file attached to it/);
  p.setAnswer({ action: 'error', message: 'timeout' });
  await assert.rejects(f.hooks['session.prompt']({ sessionID: 's1', prompt: { text: '', files: [files[0]] } }), /so this message was not sent/);
  p.setAnswer({ action: 'none' });
  const n = p.sent().length;
  await assert.rejects(f.hooks['session.prompt']({ sessionID: 's1', prompt: { text: '', files: 'a.txt' } }), /cannot read its attachments/);
  await f.hooks['session.prompt']({ sessionID: 's1', prompt: { text: '', files: [null] } });
  assert.equal(p.sent().length, n + 1, 'an entry that is no object still reaches the check, which refuses it');
});

test('2.x tool names reach the rules as the 1.x names, and a path argument counts as a file path', skip, () => {
  const read = opencode.normalize({ hook: 'tool.execute.before', tool: 'read', cwd: '/work', args: { path: '/work/.env' } });
  assert.equal(read.tool, 'read');
  assert.equal(read.input.path, '/work/.env');
  const sh = opencode.normalize({ hook: 'tool.execute.before', tool: 'bash', cwd: '/work', args: { command: 'ls' }, shell: 'bash', platform: 'linux' });
  assert.equal(sh.tool, 'bash');
  assert.equal(sh.input.command, 'ls');
});

// zn-gate check: OpenCode 2.x finds a plugin written for 1.x.
function machine(t, version) {
  const home = tempDir(t, 'zn-oc2chk-home-');
  const bin = tempDir(t, 'zn-oc2chk-bin-');
  fs.writeFileSync(path.join(bin, 'opencode'), '#!/bin/sh\necho ' + version + '\n', { mode: 0o755 });
  const env = { HOME: home, PATH: bin + path.delimiter + process.env.PATH };
  const RUNNER = path.resolve(__dirname, '..', 'lib', 'hooks', 'runner.js');
  opencode.install({ scope: 'user', home, env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false });
  return { home, env, cwd: tempDir(t, 'zn-oc2chk-cwd-'), hookTimeoutMs: hookTimeoutMs() };
}
const result = (res) => res.results.find((r) => r.id === 'opencode');

test('check: OpenCode 2.x with a plugin that has no 2.x hooks is reported as not protected, with the repair', skip, async (t) => {
  const ctx = machine(t, '2.6.1');
  const file = opencode.pluginPath({ scope: 'user', home: ctx.home, env: ctx.env });
  // The plugin that earlier zn-gate versions wrote: the 1.x function only.
  const src = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, src.slice(0, src.indexOf('// OpenCode 2.x loads')).replace(/\n$/, '') + '\n');
  assert.ok(!fs.readFileSync(file, 'utf8').includes(opencode.PLUGIN_V2_MARK));
  const res = await check(ctx);
  const r = result(res);
  assert.equal(r.state, 'not-protected');
  assert.match(r.problem, /OpenCode 2\.6\.1 does not run the zn-gate plugin/);
  assert.match(r.problem, /written for OpenCode 1\.x/);
  assert.match(r.fix, /zn hooks install opencode/);
  let s = '';
  report(res, (x) => { s += x; });
  assert.match(s, /does not run the zn-gate plugin/);
});

test('check: the plugin zn writes now is fine on OpenCode 2.x, and a 1.x OpenCode is not warned', skip, async (t) => {
  const two = result(await check(machine(t, '2.6.1')));
  assert.ok(!two.problem, String(two.problem));
  assert.equal(two.state, 'protected');
  const old = machine(t, '1.19.3');
  const file = opencode.pluginPath({ scope: 'user', home: old.home, env: old.env });
  const src = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, src.slice(0, src.indexOf('// OpenCode 2.x loads')).replace(/\n$/, '') + '\n');
  const one = result(await check(old));
  assert.ok(!one.problem, String(one.problem));
});
