'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every command is a string handed to the policy; none of them is run. The files it looks at are
// placeholders written in a temporary folder. Each case is a branch of lib/hooks/policy-shell.js that no other test reaches.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const policy = require('../lib/hooks/policy');

const VALUE = 'API_KEY=example-value-1234\n';

/** A home with a project folder holding `files`, removed after the test. */
function project(t, files) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-shell-edge-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cwd = path.join(home, 'app');
  fs.mkdirSync(cwd);
  for (const [name, text] of Object.entries(files || {})) fs.writeFileSync(path.join(cwd, name), text);
  return { home, cwd, env: {} };
}

test('a key file pattern with more brace alternatives than zn expands is refused with a reason', (t) => {
  const opts = project(t);
  for (const word of ['{a,b}'.repeat(14) + '.pem', '{' + 'x,'.repeat(3000) + 'y}.pem']) {
    assert.match(policy.readDenial(word, opts), /too broad for zn to check/);
    assert.match(policy.bashDenial('cat ' + word, opts), /too broad for zn to check/);
  }
  assert.equal(policy.bashDenial('cat {a,b}.pem', opts), null);
});

test('a key file pattern over a folder with too many entries is refused, not read as no match', (t) => {
  const opts = project(t);
  const many = path.join(opts.cwd, 'many');
  fs.mkdirSync(many);
  assert.equal(policy.bashDenial('cat many/*.pem', opts), null);
  for (let i = 0; i < 6000; i++) fs.writeFileSync(path.join(many, 'f' + i), '');
  assert.match(policy.bashDenial('cat many/*.pem', opts), /too broad for zn to check/);
});

test('the hooks file is protected in a folder inside .agents too', (t) => {
  const opts = project(t);
  for (const cmd of ['cp x .agents/hooks.json', 'cp x .agents/a/hooks.json', 'cp x .agents/a/b/hooks.json']) {
    assert.match(policy.bashDenial(cmd, opts), /agent hook or plugin settings|Antigravity hooks/, cmd);
  }
  assert.equal(policy.bashDenial('cp x .agents/skills/notes.md', opts), null);
});

test('dd that reads a .env file is refused as a read, and dd that writes it as a write', (t) => {
  const opts = project(t, { '.env': VALUE });
  assert.match(policy.bashDenial('dd if=.env of=copy.txt', opts), /holds plain-text secrets/);
  assert.match(policy.bashDenial('dd if=copy.txt of=.env', opts), /file editor tool/);
});

test('a file name between < and > is a file that is read, not a write target', (t) => {
  const opts = project(t, { '.env': 'NAME=\n' });
  assert.equal(policy.bashDenial('cat a<b>.agents/notes.md', opts), null);
  assert.equal(policy.bashDenial('cat <a>.env', opts), null);
});

test('dotenvx gitignore loads nothing, so it is allowed next to a keys file', (t) => {
  const opts = project(t, { '.env.keys': 'DOTENV_PRIVATE_KEY=example-value-1234\n' });
  assert.equal(policy.bashDenial('dotenvx gitignore', opts), null);
  assert.match(policy.bashDenial('dotenvx keypair', opts), /holds plain-text secrets/);
});

test('a cascade file is found whatever the case of its name', (t) => {
  const opts = project(t, { '.ENV.local': VALUE });
  assert.match(policy.bashDenial('dotenv -c local -- node a.js', opts), /holds plain-text secrets/);
});

test('a PowerShell alias is recognised in any letter case when a command carries a secret marker', () => {
  for (const name of ['cat', 'CAT', 'Echo', 'IWR']) {
    const r = policy.wrapPowerShell(name + ' __ZN_TOKEN__', {});
    assert.equal(r.ok, false, name);
    assert.match(r.reason, /is a PowerShell command, not a program/, name);
  }
});
