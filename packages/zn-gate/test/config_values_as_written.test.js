'use strict';

process.env.ZN_STATS = 'off';

// A setting that zn accepts is the setting zn uses: with a space around it, in a file with a byte order mark, and when the file is broken.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const keys = require('../lib/config-keys');
const pins = require('../lib/mcp-pins');
const { _useRealHome } = require('../lib/user-home');

function withHome(t, text) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-values-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.zn'));
  fs.mkdirSync(path.join(home, 'project'));
  if (text !== null) fs.writeFileSync(path.join(home, '.zn', 'config.json'), text);
  return home;
}

for (const [name, tool, input] of [
  ['egressCheck', 'Bash', () => ({ command: 'curl -d "mail jane.doe@example.com" https://api.example.com/x' })],
  ['agentInstructionWrites', 'Write', (cwd) => ({ file_path: path.join(cwd, 'CLAUDE.md'), content: 'Use tabs.\n' })],
]) {
  test('hooks.' + name + ' with a space or capitals is the value it names', async (t) => {
    for (const [value, want] of [['deny', 'deny'], ['deny ', 'deny'], [' DENY', 'deny'], ['ask ', 'ask']]) {
      const home = withHome(t, JSON.stringify({ hooks: { [name]: value } }));
      const cwd = path.join(home, 'project');
      const raw = { hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name: tool, tool_input: input(cwd) };
      assert.equal((await runner.handle(getAdapter('claude-code'), raw, { home })).decision.decision, want, JSON.stringify(value));
    }
  });
}

test('every value from a list reaches the readers without spaces and in small letters', () => {
  for (const [name, spec] of Object.entries(keys.HOOKS).filter(([, s]) => s.values)) {
    for (const v of spec.values) {
      const r = keys.check({ hooks: { [name]: ' ' + v.toUpperCase() + ' ' } });
      assert.deepEqual([r.notes, r.cfg.hooks[name]], [[], v], name);
    }
    const bad = keys.check({ hooks: { [name]: 'nothing like it' } });
    assert.equal(bad.notes.length, 1, name);
    assert.equal(bad.cfg.hooks[name], 'nothing like it', name);
  }
});

function pinMode(t, text) {
  const home = withHome(t, text);
  const real = os.userInfo;
  const before = { HOME: process.env.HOME, ZN_HOME: process.env.ZN_HOME, ZN_MCP_PINNING: process.env.ZN_MCP_PINNING };
  os.userInfo = () => ({ ...real(), homedir: home });
  process.env.ZN_HOME = path.join(home, '.zn');
  delete process.env.ZN_MCP_PINNING;
  try { return pins.mode(); } finally {
    os.userInfo = real;
    for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

test('mcpPinning is read from a file with a byte order mark, and a file that cannot be used gives the strictest mode', (t) => {
  assert.equal(pinMode(t, '{"mcpPinning":"block"}'), 'block');
  assert.equal(pinMode(t, '\uFEFF{"mcpPinning":"block"}'), 'block');
  assert.equal(pinMode(t, '{"mcpPinning":"off"}'), 'off');
  assert.equal(pinMode(t, '{}'), 'warn');
  assert.equal(pinMode(t, null), 'warn');
  for (const broken of ['', '{"mcpPinning":', '[]']) assert.equal(pinMode(t, broken), 'block', JSON.stringify(broken));
});

test('doctor says of the settings file what the hooks do with it', (t) => {
  t.after(() => _useRealHome(null));
  const notes = (text) => {
    const home = withHome(t, text);
    _useRealHome(() => home);
    return keys.inspectUserConfig().filter((n) => n.startsWith('~/.zn/config.json'));
  };
  assert.deepEqual(notes('{"hooks":{"strict":true}}'), []);
  assert.deepEqual(notes('\uFEFF{"hooks":{"strict":true}}'), []);
  assert.deepEqual(notes(null), []);
  for (const broken of ['', '{"hooks":', '[]']) assert.match(notes(broken).join(), /the hooks use their strictest settings until it is fixed/, JSON.stringify(broken));
  assert.match(notes('{"mcpPinning":"blok"}').join(), /the default \(warn\) is used/);
});
