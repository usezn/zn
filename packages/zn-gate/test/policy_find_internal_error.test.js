'use strict';

process.env.ZN_STATS = 'off';

// When the find module itself breaks, the hook refuses the command: it never lets it through unchecked.
// Its own file: the module is replaced before the policy loads it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const reach = require('../lib/hooks/find-reach');
let broken = '';
for (const name of ['reachOf', 'printedGoesTo']) {
  const real = reach[name];
  reach[name] = (...args) => { if (broken === name) throw new TypeError('broken on purpose'); return real(...args); };
}
const runner = require('../lib/hooks/runner');
const { getAdapter } = require('../lib/agents');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');

test('an error inside the find module is a refusal', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-find-err-'));
  const event = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: home, session_id: 's' });
  try {
    for (const [name, command] of [['reachOf', "find ~ -name '*.pyc' -delete"], ['printedGoesTo', 'find ~ -type f | sort']]) {
      broken = '';
      const before = await runner.handle(getAdapter('claude-code'), event(command), { home, engine: fakeEngine, vault: createFakeVault(), failMode: 'open' });
      assert.notEqual(before.decision.decision, 'deny', command);
      broken = name;
      const after = await runner.handle(getAdapter('claude-code'), event(command), { home, engine: fakeEngine, vault: createFakeVault(), failMode: 'open' });
      assert.equal(after.decision.decision, 'deny', name);
      assert.equal(after.decision.failClosed, true, name);
    }
  } finally { broken = ''; fs.rmSync(home, { recursive: true, force: true }); }
});
