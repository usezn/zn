// Tests for check-agent-lists.mjs: run with `node --test .github/scripts/check-agent-lists.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_NAMES, EXPERIMENTAL, MCP_ONLY_INIT, compareIds, countMismatches, expectedFrom, hookTableIds, main, registryProblems } from './check-agent-lists.mjs';

const IDS = Object.keys(AGENT_NAMES);
const EXPECTED = expectedFrom(IDS);
const INIT = ['claude-desktop', 'claude-code', 'cursor', 'antigravity-project', 'antigravity-shared', 'antigravity', 'codex', 'opencode', 'hermes-piagent'];

test('the registry gives eight hook agents and six supported ones', () => {
  assert.equal(EXPECTED.hook, 8);
  assert.equal(EXPECTED.supported, 6);
  assert.deepEqual(EXPERIMENTAL, ['copilot', 'gemini']);
});

test('a clean registry has no problems', () => {
  assert.deepEqual(registryProblems({ agentIds: IDS, initIds: INIT }), []);
});

test('an adapter without a display name fails', () => {
  const names = { ...AGENT_NAMES };
  delete names.zcode;
  const errs = registryProblems({ agentIds: IDS, names, initIds: INIT });
  assert.match(errs.join('\n'), /"zcode" has no display name/);
});

test('an init entry that is neither a hook agent nor allowed fails', () => {
  const errs = registryProblems({ agentIds: IDS, initIds: [...INIT, 'newbot'] });
  assert.match(errs.join('\n'), /init writes config for "newbot"/);
});

test('an allow-list entry init no longer writes fails', () => {
  const errs = registryProblems({ agentIds: IDS, initIds: INIT.filter((i) => i !== 'hermes-piagent') });
  assert.match(errs.join('\n'), /MCP_ONLY_INIT lists "hermes-piagent"/);
});

test('Hermes is allowed only through MCP_ONLY_INIT, never as a hook agent', () => {
  assert.ok(MCP_ONLY_INIT['hermes-piagent']);
  assert.equal(IDS.includes('hermes-piagent'), false);
});

test('"six supported" is right and "seven supported" is wrong', () => {
  assert.deepEqual(countMismatches('It finds the six coding agents it supports on your machine.', EXPECTED), []);
  assert.deepEqual(countMismatches('Supported agents (six): Claude Code.', EXPECTED), []);
  assert.match(countMismatches('Supported agents (seven): Claude Code, Copilot.', EXPECTED).join('\n'), /seven/);
});

test('"eight supported agents" is wrong: the six supported count applies', () => {
  assert.match(countMismatches('There are eight supported agents, so one check can add up to eight records.', EXPECTED).join('\n'), /eight supported agents/);
});

test('the hook agent count is checked in sentences about hooks', () => {
  assert.deepEqual(countMismatches('Eight agents take the hooks: claude-code, codex.', EXPECTED), []);
  assert.deepEqual(countMismatches('the eight agents zn-gate can install hooks for: six supported, plus two experimental.', EXPECTED), []);
  assert.match(countMismatches('zn-gate can install its hooks for seven coding agents.', EXPECTED).join('\n'), /seven coding agents/);
});

test('an agent count outside a hook or install sentence is not checked', () => {
  assert.deepEqual(countMismatches('Two agents in one project can write the same log.', EXPECTED), []);
});

test('hookTableIds reads each row of the section and skips other sections', () => {
  const md = [
    '# Title', '', '## Agents with hooks', '', '| Agent | Install |', '| - | - |',
    '| Claude Code | x |', '| [Cursor](editors/cursor.md) | y |', '| GitHub Copilot (CLI experimental) | z |',
    '| Google Antigravity | w |', '| ZCode desktop app | v |', '| Gemini CLI (experimental) | u |', '| Codex CLI | t |', '| OpenCode | s |',
    '', '## Agents with MCP only', '', '| Agent | Install |', '| Windsurf | q |', '',
  ].join('\n');
  const { ids, errs } = hookTableIds(md);
  assert.deepEqual(errs, []);
  assert.deepEqual(compareIds(ids, IDS, 'table'), []);
});

test('a missing hook agent row, a repeated row and an unknown row are reported', () => {
  assert.match(compareIds(['cursor', 'cursor'], IDS, 'table').join('\n'), /lists "cursor" twice/);
  assert.match(compareIds(['cursor'], IDS, 'table').join('\n'), /does not list "codex"/);
  assert.match(compareIds([...IDS, 'hermes-piagent'], IDS, 'table').join('\n'), /"hermes-piagent", which is not a hook agent/);
});

test('the real repository passes the check', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  assert.deepEqual(main(root), []);
});
