'use strict';
process.env.ZN_STATS = 'off';

// zn-gate init with a usezn Claude Code marketplace that is already added at an older plugin tag. Claude Code refuses
// `marketplace add` with "source does not match": init must remove the stale marketplace first, and when the add still
// fails it must print the exact commands, and not go on to install the plugin.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { plan, guide } = require('../lib/init-guide');
const { tempDir } = require('./helpers/tmp');

const CLAUDE = path.resolve('/opt/bin/claude');
const OLD_TAG = 'usezn/zn#plugin-v0.0.1';

function machine(t, known) {
  const home = tempDir(t, 'zn-init-stale-home-');
  fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
  if (known) fs.writeFileSync(path.join(home, '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify(known));
  const env = { HOME: home, PATH: '' };
  // The plugin needs Node.js 20.19 or later: that version is injected, as in init_guide.test.js.
  return { home, env, cwd: tempDir(t, 'zn-init-stale-cwd-'), claude: CLAUDE, temporary: false, nodeVersion: '22.12.0', ancestry: () => null };
}

const claudeItem = (items) => items.find((i) => i.id === 'claude-code');
const manuals = (item) => item.steps.map((s) => s.manual);

test('plan: a usezn marketplace at an older plugin tag is removed before the add', async (t) => {
  const m = machine(t, { usezn: { source: { source: 'github', repo: 'usezn/zn', ref: 'plugin-v0.0.1' } } });
  const { items } = await plan(m);
  const steps = manuals(claudeItem(items));
  const remove = steps.indexOf('claude plugin marketplace remove usezn');
  const add = steps.findIndex((s) => /^claude plugin marketplace add usezn\/zn#plugin-v/.test(s));
  assert.ok(remove >= 0, steps.join(' | '));
  assert.ok(remove < add, steps.join(' | '));
});

test('plan: no stale marketplace (none yet, or the current tag): no remove step', async (t) => {
  const none = await plan(machine(t, null));
  assert.ok(!manuals(claudeItem(none.items)).some((s) => /marketplace remove/.test(s)));
  const current = await plan(machine(t, { usezn: { source: { source: 'github', repo: 'usezn/zn', ref: 'plugin-v' + require('../package.json').version } } }));
  assert.ok(!manuals(claudeItem(current.items)).some((s) => /marketplace remove/.test(s)), manuals(claudeItem(current.items)).join(' | '));
});

test('guide: when the add says "source does not match", it prints the exact commands and does not install the plugin', async (t) => {
  const m = machine(t, { usezn: { source: { source: 'github', repo: 'usezn/zn', ref: OLD_TAG.split('#')[1] } } });
  const calls = [];
  let out = '';
  const run = (step) => {
    calls.push(step.label);
    if (/^add /.test(step.label) || step.label === 'add the usezn plugin marketplace') return { ok: false, stderr: 'Error: source does not match the existing marketplace "usezn"' };
    return { ok: true, stderr: '' };
  };
  await guide({ ...m, stdin: { isTTY: true }, write: (x) => { out += x; }, run, confirm: async () => true });
  assert.ok(calls.includes('remove the usezn marketplace that points at another plugin tag'), calls.join(' | '));
  assert.ok(!calls.includes('install the zn-gate plugin'), 'the plugin was installed after a failed marketplace add');
  assert.match(out, /claude plugin marketplace remove usezn; claude plugin marketplace add usezn\/zn#plugin-v/);
  assert.match(out, /claude plugin install zn-gate@usezn/);
});
