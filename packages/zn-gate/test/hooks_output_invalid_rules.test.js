'use strict';
process.env.ZN_STATS = 'off';

// A project rules file that cannot be used must not make tool output look clean.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const adapter = require('../lib/agents/claude-code');
const runner = require('../lib/hooks/runner');
const rules = require('../lib/rules');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');

function postTool(cwd) {
  return { session_id: 'abc123', cwd, permission_mode: 'default', hook_event_name: 'PostToolUse', tool_name: 'WebFetch',
    tool_input: { url: 'https://example.com/' }, tool_response: { result: 'An ordinary page with nothing unusual on it.', url: 'https://example.com/' }, tool_use_id: 'toolu_09' };
}

for (const [label, file, body] of [
  ['an unparsable zn.config.json', 'zn.config.json', '{ "bannedPatterns": ['],
  ['an invalid .znrules pattern', '.znrules', '(unclosed\n'],
]) {
  test(label + ' is reported on tool output instead of passing it as clean', async (t) => {
    const dir = tempDir(t, 'zn-badrules-');
    const home = tempDir(t, 'zn-badrules-home-');
    fs.writeFileSync(path.join(dir, file), body);
    const cwd = process.cwd();
    process.chdir(dir);
    const writes = [];
    t.mock.method(process.stderr, 'write', (s) => { writes.push(String(s)); return true; });
    t.after(() => { process.chdir(cwd); rules.loadCustomConfig(true); });
    rules.loadCustomConfig(true);
    const res = await runner.handle(adapter, postTool(dir), { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', home });
    assert.ok(res.output, 'the agent gets an answer');
    assert.match(JSON.stringify(res.output), /project rules in .* are not valid/);
    assert.ok(writes.some((w) => /not valid, so its custom patterns are not applied/.test(w)), 'stderr says so');
  });
}
