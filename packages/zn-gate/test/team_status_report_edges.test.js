'use strict';
/*
 * Edge cases of the Team status report body: agentsFrom() with unknown agent ids, unknown hook states and an empty
 * list, and isAllowedBody() with agent states outside AGENT_STATES, one extra field and an empty agent list.
 * Pure functions, no server.
 */
const test = require('node:test');
const assert = require('node:assert');

const { agentsFrom, isAllowedBody, AGENT_STATES } = require('../lib/team/status-report');

const userFile = (...statuses) => ({ file: '/home/example/.agent/hooks.json', scope: 'user', rows: statuses.map((status) => ({ status })) });
const GOOD = { zn_gate_version: '1.19.0', os: 'linux', policy: { version: 1, state: 'active' }, agents: [{ id: 'codex', state: 'ok' }] };

test('agentsFrom leaves out agent ids it does not know', () => {
  assert.deepStrictEqual(agentsFrom({ agents: [{ id: 'example-agent', files: [userFile('OK')] }] }), []);
  assert.deepStrictEqual(agentsFrom({ agents: [
    { id: 'fake-agent-1', files: [userFile('BROKEN')] },
    { id: 'Codex', files: [userFile('BROKEN')] }, // ids are matched exactly, not case-insensitively
    { id: 'codex', files: [userFile('OK')] },
  ] }), [{ id: 'codex', state: 'ok' }]);
});

test('agentsFrom ignores hook states outside the allowed list', () => {
  assert.deepStrictEqual(AGENT_STATES, ['ok', 'stale', 'broken']);
  assert.deepStrictEqual(agentsFrom({ agents: [{ id: 'cursor', files: [userFile('MISSING', 'unknown', '')] }] }), [], 'no known state, no entry');
  assert.deepStrictEqual(agentsFrom({ agents: [{ id: 'cursor', files: [userFile('FAILED', 'STALE', 'crashed')] }] }), [{ id: 'cursor', state: 'stale' }]);
});

test('agentsFrom ignores extra fields on its input and returns only id and state', () => {
  const out = agentsFrom({ agents: [{ id: 'gemini', name: 'Example', extra: 'x', files: [{ ...userFile('OK'), note: 'n' }] }] });
  assert.deepStrictEqual(out, [{ id: 'gemini', state: 'ok' }]);
  assert.deepStrictEqual(Object.keys(out[0]), ['id', 'state']);
});

test('agentsFrom returns an empty list for an empty or missing agent list', () => {
  assert.deepStrictEqual(agentsFrom({ agents: [] }), []);
  assert.deepStrictEqual(agentsFrom({}), []);
  assert.deepStrictEqual(agentsFrom({ agents: 'not-a-list' }), []);
  assert.deepStrictEqual(agentsFrom(null), []);
  assert.deepStrictEqual(agentsFrom(undefined), []);
});

test('isAllowedBody refuses an unknown agent id', () => {
  assert.ok(isAllowedBody(GOOD));
  for (const id of ['example-agent', 'Codex', '', 'codex ']) {
    assert.strictEqual(isAllowedBody({ ...GOOD, agents: [{ id, state: 'ok' }] }), false, JSON.stringify(id));
  }
});

test('isAllowedBody refuses an agent state outside AGENT_STATES', () => {
  for (const state of ['OK', 'missing', 'active', '', null, 0]) {
    assert.strictEqual(isAllowedBody({ ...GOOD, agents: [{ id: 'codex', state }] }), false, JSON.stringify(state));
  }
  for (const state of AGENT_STATES) assert.strictEqual(isAllowedBody({ ...GOOD, agents: [{ id: 'codex', state }] }), true, state);
});

test('isAllowedBody refuses a body with one extra field, at any level', () => {
  assert.strictEqual(isAllowedBody({ ...GOOD, extra: 1 }), false);
  assert.strictEqual(isAllowedBody({ ...GOOD, policy: { ...GOOD.policy, extra: 1 } }), false);
  assert.strictEqual(isAllowedBody({ ...GOOD, agents: [{ id: 'codex', state: 'ok', extra: 1 }] }), false);
});

test('isAllowedBody accepts an empty agent list', () => {
  assert.strictEqual(isAllowedBody({ ...GOOD, agents: [] }), true);
});
