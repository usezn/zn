'use strict';

process.env.ZN_STATS = 'off';

// Deny branches of the hook policy that no other test reaches: a file named by an agent configuration variable, a file
// in an agent plugin folder, a glob built from an unset credential or agent variable, a glob whose look at the disk runs
// out of budget, and a command with an unterminated quote. Only fictitious paths in a temporary folder are used. The
// policy classifies them; nothing is read from or run in them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const policy = require('../lib/hooks/policy');

// An empty home and project folder, so the classification reads nothing else from the disk.
function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-deny-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const cwd = path.join(dir, 'project');
  fs.mkdirSync(home);
  fs.mkdirSync(cwd);
  return { dir, home, cwd };
}

test('a file that OPENCODE_CONFIG names is agent configuration and is refused', (t) => {
  const { dir, home, cwd } = sandbox(t);
  // A name the agent patterns do not match, so only the variable names the file.
  const file = path.join(dir, 'custom-agent-settings.txt');
  const c = policy.classifyPath(file, { home, cwd, env: { OPENCODE_CONFIG: file } });
  assert.deepEqual(c, { kind: 'agent_config', reason: 'the agent configuration file the environment names' });
});

test('a file in the plugin cache folder that CLAUDE_CODE_PLUGIN_CACHE_DIR names is an agent plugin and is refused', (t) => {
  const { dir, home, cwd } = sandbox(t);
  const cache = path.join(dir, 'plugin-cache');
  fs.mkdirSync(cache);
  const env = { CLAUDE_CODE_PLUGIN_CACHE_DIR: cache };
  const c = policy.classifyPath(path.join(cache, 'hooks.js'), { home, cwd, env });
  assert.deepEqual(c, { kind: 'agent_config', reason: 'the agent plugins' });
  assert.equal(policy.classifyPath(path.join(dir, 'elsewhere.js'), { home, cwd, env }), null);
});

test('a glob built from an unset agent configuration variable is refused', (t) => {
  const { home, cwd } = sandbox(t);
  const c = policy.globClass('$CLAUDE_CONFIG_DIR/*.json', { home, cwd, env: {} });
  assert.deepEqual(c, { kind: 'agent_config', reason: 'a pattern built from $CLAUDE_CONFIG_DIR' });
});

test('a glob built from an unset credential variable is refused', (t) => {
  const { home, cwd } = sandbox(t);
  const c = policy.globClass('$KUBECONFIG*', { home, cwd, env: {} });
  assert.deepEqual(c, { kind: 'credential', reason: 'a pattern built from $KUBECONFIG' });
});

test('a glob whose folder look is over the command budget is refused as too broad to check', (t) => {
  const { dir, home, cwd } = sandbox(t);
  const folder = path.join(dir, 'folder');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'plain text\n');
  fs.writeFileSync(path.join(folder, 'other.txt'), 'plain text\n');
  const spent = { until: Date.now() + 60000, disk: 0 };
  const c = policy.globClass(path.join(folder, '*'), { home, cwd, env: {}, budget: spent });
  assert.deepEqual(c, { kind: 'credential', reason: 'a pattern too broad to check' });
  // The same glob with budget to spare is checked and the plain files pass.
  const roomy = { until: Date.now() + 60000, disk: 1000 };
  assert.equal(policy.globClass(path.join(folder, '*'), { home, cwd, env: {}, budget: roomy }), null);
});

test('a key-file glob whose look at the disk runs out of budget is refused as too many paths, not read', (t) => {
  const { dir, home, cwd } = sandbox(t);
  const folder = path.join(dir, 'keys');
  fs.mkdirSync(folder);
  for (const n of ['a', 'b', 'c']) fs.writeFileSync(path.join(folder, n + '.pem'), 'not a key\n');
  const pattern = path.join(folder, '*.pem');
  const tight = { until: Date.now() + 60000, disk: 1 };
  const denial = policy.readDenial(pattern, { home, cwd, env: {}, budget: tight });
  assert.match(denial, /too many paths for zn to check in time, so it was blocked/);
  // With budget to spare the same files are read, and plain text is allowed.
  const roomy = { until: Date.now() + 60000, disk: 1000 };
  assert.equal(policy.readDenial(pattern, { home, cwd, env: {}, budget: roomy }), null);
});

test('a command with a quote that is not closed is refused, with the reason to close it', () => {
  const r = policy.wrapWithZnRun('curl -H "Authorization: token __ZN_GITHUB_TOKEN__', 'zn run --');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'zn: this command has a quote that is not closed, so zn cannot read it. Close the quote and try again.');
});
