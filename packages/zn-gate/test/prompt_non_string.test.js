'use strict';

// UserPromptSubmit in Claude Code, Codex and ZCode: a prompt sent as a list or an object is checked on the text it holds,
// like a prompt sent as a string. One nested deeper or wider than zn reads is blocked, never passed. Values are fictitious.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');

const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const { promptTextOf } = require('../lib/prompt-text');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');

const KEY = 'AKIAIOSFODNN7EXAMPLE'; // the documentation example key of AWS

const AGENTS = {
  'claude-code': { blocked: (o) => o && o.decision === 'block' },
  codex: { blocked: (o) => o && o.decision === 'block' },
  zcode: { blocked: (o) => o && o.continue === false },
};

function run(adapter, prompt) {
  const raw = { hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: '/w', prompt };
  return runner.handle(adapter, raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', znRunPrefix: 'ZN_AGENT=x "node" "run.js" --' });
}

function nested(depth, leaf) {
  let v = leaf;
  for (let i = 0; i < depth; i++) v = { a: v };
  return v;
}

for (const [id, { blocked }] of Object.entries(AGENTS)) {
  const adapter = getAdapter(id);

  test(id + ': a secret in a prompt sent as a string, a list or an object is blocked', async () => {
    for (const p of ['use ' + KEY + ' now', ['use ' + KEY + ' now'], { text: 'use ' + KEY + ' now' }, [{ type: 'text', text: 'use ' + KEY + ' now' }], { content: [{ text: 'x' }, { text: KEY }] }]) {
      const r = await run(adapter, p);
      assert.ok(blocked(r.output), JSON.stringify(p));
      assert.ok(!JSON.stringify(r.output).includes(KEY));
    }
  });

  test(id + ': a harmless prompt sent as a list or an object is allowed, as are a number, null and a missing prompt', async () => {
    for (const p of ['list my files please', ['list my files please'], { text: 'list my files please' }, [{ type: 'text', text: 'list my files please' }], 42, null, true, undefined, [], {}]) {
      const r = await run(adapter, p);
      assert.equal(r.output, null, JSON.stringify(p));
    }
  });

  test(id + ': a prompt nested deeper than zn reads is blocked with a clear message', async () => {
    const r = await run(adapter, nested(20, 'list my files please'));
    assert.ok(blocked(r.output));
    assert.match(JSON.stringify(r.output), /could not read all of the prompt/);
    // Too many nodes.
    const wide = await run(adapter, Array.from({ length: 600 }, () => ['x']));
    assert.ok(blocked(wide.output));
  });
}

test('promptTextOf reads strings, lists and objects within the bounds', () => {
  assert.deepEqual(promptTextOf('abc'), { text: 'abc', unreadable: false });
  assert.deepEqual(promptTextOf(['a', { k: 'v' }, 3]), { text: 'a\nk\nv', unreadable: false });
  assert.deepEqual(promptTextOf(undefined), { text: '', unreadable: false });
  assert.deepEqual(promptTextOf(7), { text: '', unreadable: false });
  assert.equal(promptTextOf(nested(10, 'x')).unreadable, true);
});
