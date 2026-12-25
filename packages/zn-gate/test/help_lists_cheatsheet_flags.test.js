'use strict';
// Every flag named in docs/commands-cheatsheet.md must also appear in `zn-gate --help`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repo = path.resolve(__dirname, '..', '..', '..');
const cheatPath = path.join(repo, 'docs', 'commands-cheatsheet.md');
const cli = path.join(__dirname, '..', 'bin', 'cli.js');
const present = fs.existsSync(cheatPath);
const opts = { skip: present ? false : 'docs not present' };

function cheatFlags() {
  const flags = new Set();
  if (!present) return flags;
  for (const line of fs.readFileSync(cheatPath, 'utf8').split('\n')) {
    const cells = line.split(/(?<!\\)\|/).map((c) => c.trim());
    if (cells.length < 4) continue;
    if (!/^\[`([^`]+)`\]\(cli\.md#([^)]+)\)$/.test(cells[1] || '')) continue;
    for (const code of (cells[2] || '').matchAll(/`([^`]+)`/g)) {
      for (const f of code[1].matchAll(/(?<![\w-])(--?[A-Za-z][\w-]*)/g)) flags.add(f[1]);
    }
  }
  return flags;
}

test('zn-gate --help names every flag of the command cheat sheet', opts, () => {
  const flags = [...cheatFlags()].sort();
  assert.ok(flags.length > 20, 'found ' + flags.length + ' flags');
  const help = spawnSync(process.execPath, [cli, '--help'], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { NO_COLOR: '1', ZN_STATS: 'off' }),
  });
  assert.equal(help.status, 0, help.stderr);
  const missing = flags.filter((f) => !help.stdout.includes(f));
  assert.deepEqual(missing, [], 'flags in docs/commands-cheatsheet.md missing from zn-gate --help: ' + missing.join(', '));
});

test('zn-gate --help names the commands the cheat sheet lists for team, secrets and evidence', opts, () => {
  const help = spawnSync(process.execPath, [cli, '--help'], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { NO_COLOR: '1', ZN_STATS: 'off' }),
  });
  assert.equal(help.status, 0, help.stderr);
  for (const name of ['team status-report', 'secrets-mcp', 'evidence keygen', 'evidence checkpoint', '--foreground', '--approve', '--no-mcp', '-v', '--version']) {
    assert.ok(help.stdout.includes(name), 'zn-gate --help does not name ' + name);
  }
});
