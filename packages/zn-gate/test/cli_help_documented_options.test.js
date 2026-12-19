'use strict';
// Every option and subcommand that docs/cli.md documents for these commands is also in `zn-gate --help`.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const r = spawnSync(process.execPath, [CLI, '--help'], {
  encoding: 'utf8',
  input: '',
  env: Object.assign({}, process.env, { NO_COLOR: '1', ZN_STATS: 'off', ZN_LOCAL_ONLY: 'true' }),
});

const DOCUMENTED = {
  audit: ['--approve', '-o FILE', 'low|medium|high|critical|none'],
  shield: ['[--shadow] -- <command>'],
  canary: ['canary create [--path FILE]'],
  'secret set': ['[--in header|query|body] [--force]'],
  'secret allow': ['[--in header|query|body] [--mode proxy|env|file] [--replace]'],
  'secret import': ['[--all] [--keys A,B]', '[--force]'],
  'secret adopt': ['--name NAME'],
  'secrets-mcp': ['[--agent ID]'],
  'team status-report': ['team status-report [accept|stop]'],
};

for (const [command, parts] of Object.entries(DOCUMENTED)) {
  test('zn-gate --help lists the documented options of ' + command, () => {
    assert.strictEqual(r.status, 0, r.stderr);
    for (const s of parts) assert.ok(r.stdout.includes(s), command + ': the help should mention ' + s);
  });
}
