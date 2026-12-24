'use strict';
// Every command that has a section in docs/cli.md answers --help with exit
// code 0, some text on stdout and nothing on stderr. This pins the behaviour
// as it is today. It runs with an empty temporary home and no network.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const DOC = path.join(__dirname, '..', '..', '..', 'docs', 'cli.md');

// Headings like "### `scan`" or "#### `secret set`" give the command words.
function documentedCommands() {
  const out = [];
  for (const line of fs.readFileSync(DOC, 'utf8').split(/\r?\n/)) {
    const m = /^#{3,4} `([a-z][a-z -]*)`\s*$/.exec(line);
    if (m) out.push(m[1].trim().split(/\s+/));
  }
  return out;
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-help-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

function help(words, flag = '--help') {
  return spawnSync(process.execPath, [CLI, ...words, flag], {
    encoding: 'utf8',
    input: '',
    timeout: 20000,
    env: { ...process.env, HOME: home, USERPROFILE: home, ZN_LOCAL_ONLY: 'true' },
  });
}

test('docs/cli.md lists commands to check', () => {
  const cmds = documentedCommands();
  assert.ok(cmds.length > 30, 'found ' + cmds.length);
  for (const known of ['init', 'scan', 'vault', 'team']) {
    assert.ok(cmds.some((c) => c.join(' ') === known), known);
  }
});

for (const words of documentedCommands()) {
  for (const flag of ['--help', '-h']) {
    test(`${words.join(' ')} ${flag} exits 0 with text on stdout and nothing on stderr`, () => {
      const r = help(words, flag);
      assert.strictEqual(r.error, undefined);
      assert.strictEqual(r.status, 0, 'exit code; stderr: ' + r.stderr);
      assert.ok(r.stdout.trim().length > 0, 'stdout is empty');
      assert.strictEqual(r.stderr, '');
    });
  }
}

test('vault log export without --otlp is a usage error: stderr and exit 2', () => {
  const r = spawnSync(process.execPath, [CLI, 'vault', 'log', 'export'], {
    encoding: 'utf8', input: '', timeout: 20000,
    env: { ...process.env, HOME: home, USERPROFILE: home, ZN_LOCAL_ONLY: 'true' },
  });
  assert.strictEqual(r.status, 2);
  assert.strictEqual(r.stdout, '');
  assert.match(r.stderr, /^usage: zn vault log export/);
});
