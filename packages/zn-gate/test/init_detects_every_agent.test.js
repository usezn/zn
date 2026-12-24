'use strict';

// zn-gate init and check find every supported agent, and name every one of them when none is found.
// The list of agents is the one `zn hooks install` uses (lib/agents/index.js): nothing here lists them a second time
// except the check that each id has a way to be found. Fictitious home folders and PATH folders only, in temp dirs.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { getAdapter, AGENT_IDS, AGENT_LABELS, supportedAgentsText } = require('../lib/agents');
const { plan, guide } = require('../lib/init-guide');

function tempDir(t, prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

// The program each agent runs as (every adapter but Antigravity looks for it on PATH first, then for its folder; ZCode's program is zcode).
// Antigravity is found by its folder only (see below).
const PROGRAM = { 'claude-code': 'claude', codex: 'codex', cursor: 'cursor', opencode: 'opencode', copilot: 'copilot', gemini: 'gemini', zcode: 'zcode' };

/* A PATH folder holding an executable stub for one program (named the three ways Windows may look for it). */
function binWith(t, program) {
  const bin = tempDir(t, 'zn-init-bin-');
  for (const name of [program, program + '.cmd', program + '.exe']) {
    const f = path.join(bin, name);
    fs.writeFileSync(f, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(f, 0o755);
  }
  return bin;
}

function emptyMachine(t) {
  const home = tempDir(t, 'zn-init-home-');
  return { home, cwd: tempDir(t, 'zn-init-cwd-'), claude: null, ancestry: () => null };
}

test('every agent hooks install knows has a name and a way to be found', () => {
  assert.deepEqual(Object.keys(AGENT_LABELS).sort(), [...AGENT_IDS].sort());
  for (const id of AGENT_IDS) {
    assert.ok(id === 'antigravity' || PROGRAM[id], id + ' has no program in this test');
  }
});

for (const id of AGENT_IDS.filter((i) => PROGRAM[i])) {
  test('detect: ' + id + ' is found when its program is on PATH and its folder does not exist yet', (t) => {
    const m = emptyMachine(t);
    const bin = binWith(t, PROGRAM[id]);
    assert.equal(getAdapter(id).detect({ home: m.home, env: { HOME: m.home, PATH: bin } }), true);
    assert.equal(getAdapter(id).detect({ home: m.home, env: { HOME: m.home, PATH: '' } }), false);
  });
}

test('detect: antigravity is found by its folder', (t) => {
  const m = emptyMachine(t);
  const env = { HOME: m.home, PATH: '' };
  assert.equal(getAdapter('antigravity').detect({ home: m.home, env }), false);
  fs.mkdirSync(path.join(m.home, '.gemini', 'antigravity'), { recursive: true });
  assert.equal(getAdapter('antigravity').detect({ home: m.home, env }), true);
});

for (const id of AGENT_IDS.filter((i) => PROGRAM[i])) {
  test('plan: ' + id + ' alone on PATH is found, with a step to set it up', async (t) => {
    const m = emptyMachine(t);
    const env = { HOME: m.home, PATH: binWith(t, PROGRAM[id]) };
    const { items } = await plan({ ...m, env, claude: id === 'claude-code' ? path.resolve('/opt/bin/claude') : null, temporary: false });
    assert.deepEqual(items.filter((i) => i.found).map((i) => i.id), [id]);
    assert.ok(items.find((i) => i.id === id).steps.length > 0);
  });
}

test('guide: with only GitHub Copilot installed it is found and a step is shown', async (t) => {
  const m = emptyMachine(t);
  const env = { HOME: m.home, PATH: binWith(t, 'copilot') };
  let text = '';
  const code = await guide({ ...m, env, claude: null, temporary: false, stdin: { isTTY: false }, write: (s) => { text += s; } });
  assert.doesNotMatch(text, /GitHub Copilot\s+not found on this machine/);
  assert.doesNotMatch(text, /No supported coding agent was found/);
  assert.match(text, /zn(\.cmd)? hooks install copilot/);
  assert.match(text, /set up yet/, String(code));
});

test('guide: with no agent, the message names every supported agent, Gemini and Copilot included', async (t) => {
  const m = emptyMachine(t);
  let text = '';
  const code = await guide({ ...m, env: { HOME: m.home, PATH: '' }, stdin: { isTTY: false }, write: (s) => { text += s; } });
  assert.equal(code, 1);
  const first = text.split('\n').find((l) => l.startsWith('No supported coding agent was found'));
  assert.ok(first, text);
  for (const id of AGENT_IDS) assert.ok(first.includes(AGENT_LABELS[id]), id + ' missing in: ' + first);
  assert.ok(first.includes(supportedAgentsText()));
});
