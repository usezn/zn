'use strict';
// zn-gate stats: names read from stats.json are printed without escape sequences or control characters.
// The expected lines are the same as in the Python test (test_stats_control_chars.py).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-stats-ctrl-test-'));
process.env.ZN_HOME = home;
process.env.HOME = home;
process.env.USERPROFILE = home;
delete process.env.ZN_STATS;
const stats = require('../lib/stats');
const cli = require('../lib/stats-cli');

test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const [ESC, BEL, CR, DEL, C1_CSI] = [27, 7, 13, 127, 0x9b].map((n) => String.fromCharCode(n));
const COUNTS = { checked: 3, blocked: 1, warned: 0, redacted: 2 };
const KEYS = [
  'hook:colour' + ESC + '[31mred' + ESC + '[0m',
  'hook:clip' + ESC + ']52;c;ZXZpbA==' + BEL + 'end',
  'hook:over' + CR + 'written',
  'hook:c1' + C1_CSI + '31mx',
  'hook:del' + DEL + 'char',
  'shield:unicode-é中',
  'hook:plain-agent',
];
const EXPECTED_AGENT_LINES = [
  '    colour red  (agent hooks): 3 events, 1 blocked, 2 replaced',
  '    clip ]52;c;ZXZpbA== end (agent hooks): 3 events, 1 blocked, 2 replaced',
  '    over written (agent hooks): 3 events, 1 blocked, 2 replaced',
  '    c1 31mx (agent hooks): 3 events, 1 blocked, 2 replaced',
  '    del char (agent hooks): 3 events, 1 blocked, 2 replaced',
  '    unicode-é中 (shield (wrapped MCP servers)): 3 events, 1 blocked, 2 replaced',
  '    plain-agent (agent hooks): 3 events, 1 blocked, 2 replaced',
];

// Any C0 control other than a line feed, DEL or a C1 control.
const hasControl = (s) => Array.from(s).some((c) => { const n = c.codePointAt(0); return (n < 32 && n !== 10) || (n >= 127 && n <= 159); });

async function run(args) { let out = ''; const code = await cli.run(args, (s) => { out += s; }, { confirm: async () => false }); return { code, out }; }

function writeStats() {
  const entries = {};
  for (const k of KEYS) entries[k] = { ...COUNTS, detections: { ['AWS_KEY' + ESC + '[31m']: 2, GITHUB_TOKEN: 1 } };
  fs.writeFileSync(path.join(home, 'stats.json'), JSON.stringify({ version: 1, days: { [stats.today()]: entries }, events: {} }));
}

test('agent and type names read from stats.json print without control characters', async () => {
  writeStats();
  const r = await run([]);
  assert.equal(r.code, 0);
  assert.equal(hasControl(r.out), false);
  const lines = r.out.split('\n');
  for (const want of EXPECTED_AGENT_LINES) assert.ok(lines.includes(want), 'missing line: ' + JSON.stringify(want));
  assert.ok(r.out.includes('Secret types found: AWS_KEY  14, GITHUB_TOKEN 7'));
});

test('--json prints the names with every control character escaped, and they parse back unchanged', async () => {
  writeStats();
  const r = await run(['--json']);
  assert.equal(r.code, 0);
  assert.equal(hasControl(r.out), false);
  assert.deepEqual(Object.keys(JSON.parse(r.out).byKey).sort(), [...KEYS].sort());
});
