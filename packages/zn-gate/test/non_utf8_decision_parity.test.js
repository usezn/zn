'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: each case is a string given to the evaluators. Nothing is run and no real path is read.
// Shared with packages/zn-gate-py/tests/test_non_utf8_decision_parity.py: invalid UTF-8 bytes, overlong encodings,
// lone surrogates and NUL bytes in a command or a path never hide a protected path or a destructive command, and
// ordinary non-ASCII names stay allowed. Neither package may throw.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const policy = require('../lib/hooks/policy');
const destructive = require('../lib/destructive');
const guard = require('../lib/guard');
const fx = require('./fixtures/non_utf8_decision_parity.json');

const HOME = path.join(path.sep, 'home', 'sample');
const O = { cwd: path.join(HOME, 'proj'), home: HOME, env: {}, destructiveRules: destructive.RULES.map((r) => r.replace(/^destructive:/, '')) };

function textOf(c) {
  return c.b64 !== undefined ? Buffer.from(c.b64, 'base64').toString('utf8') : c.text;
}

// The hook decision: the guard, the destructive check and the policy for the tool, as the hook runs them.
function refused(c) {
  const s = textOf(c);
  const t = c.tool.toLowerCase();
  const input = t === 'bash' ? { command: s } : { file_path: s, content: 'x' };
  if (guard.checkToolCall(c.tool, input).verdict === 'block') return true;
  if (t === 'bash') return Boolean(destructive.checkCommand(s).verdict === 'block' || policy.bashDenial(s, O));
  return Boolean(policy.readDenial(s, O) || (t !== 'read' && policy.writeDenial(s, O)));
}

test('the fixture holds every kind of malformed text and its benign look-alikes', () => {
  assert.ok(fx.cases.length >= 40);
  for (const k of ['inv-', 'overlong-', 'sur-', 'nul-', 'ok-']) assert.ok(fx.cases.some((c) => c.id.startsWith(k)), k);
});

test('malformed text that could hide a protected path or a destructive command is refused', () => {
  for (const c of fx.cases.filter((x) => x.expect === 'block')) assert.equal(refused(c), true, c.id);
});

test('ordinary non-ASCII names and a stray byte in an unprotected name are allowed', () => {
  for (const c of fx.cases.filter((x) => x.expect === 'allow')) assert.equal(refused(c), false, c.id);
});
