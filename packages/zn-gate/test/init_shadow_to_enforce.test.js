'use strict';

// `init --wrap-mcp` on a server already wrapped with --shadow switches it to enforce (removes --shadow) and says so;
// `init --revert` still restores the file as it was before the first wrap. Invented servers, temporary folders.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { configureEnvironments } = require('../lib/init');

const TMP = fs.realpathSync(os.tmpdir());

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(TMP, 'zn-init-enforce-'));
  try { fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const JSON_ENV = (file) => [{ name: 'Claude Desktop', id: 'claude-desktop', filePath: file, key: 'mcpServers', format: 'mcpServers-json' }];

test('init - mcpServers JSON: shadow wrapper becomes enforce, reported, revert restores the original', () => {
  withDir((dir) => {
    const file = path.join(dir, 'claude.json');
    const original = JSON.stringify({ mcpServers: { fetch: { command: 'uvx', args: ['mcp-server-fetch'] } } }, null, 2);
    fs.writeFileSync(file, original);
    const list = JSON_ENV(file);

    assert.equal(configureEnvironments({ envList: list, shadow: true }).actions[0].status, 'shielded');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.fetch.args, ['-y', 'zn-gate', 'shield', '--shadow', '--', 'uvx', 'mcp-server-fetch']);

    const act = configureEnvironments({ envList: list }).actions[0];
    assert.equal(act.status, 'shielded');
    assert.equal(act.switchedToEnforce, 1);
    assert.equal(act.shadow, false);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.fetch.args, ['-y', 'zn-gate', 'shield', '--', 'uvx', 'mcp-server-fetch']);

    // Nothing left to change: the same run again is a no-op.
    assert.equal(configureEnvironments({ envList: list }).actions[0].status, 'already_shielded');

    assert.equal(configureEnvironments({ envList: list, revert: true }).actions[0].status, 'reverted');
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  });
});

test('init - a --shadow after the -- belongs to the server and is kept', () => {
  withDir((dir) => {
    const file = path.join(dir, 'claude.json');
    const args = ['-y', 'zn-gate', 'shield', '--', 'uvx', 'some-server', '--shadow'];
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { s: { command: 'npx', args } } }));
    assert.equal(configureEnvironments({ envList: JSON_ENV(file) }).actions[0].status, 'already_shielded');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.s.args, args);
  });
});

test('init - --shadow on a shadow wrapper changes nothing; a dry run changes no file', () => {
  withDir((dir) => {
    const file = path.join(dir, 'claude.json');
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { s: { command: 'npx', args: ['-y', 'zn-gate', 'shield', '--shadow', '--', 'uvx', 'x'] } } }));
    const list = JSON_ENV(file);
    assert.equal(configureEnvironments({ envList: list, shadow: true }).actions[0].status, 'already_shielded');
    const before = fs.readFileSync(file, 'utf8');
    assert.equal(configureEnvironments({ envList: list, dryRun: true }).actions[0].status, 'would_shield');
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  });
});

test('init - OpenCode and Codex shadow wrappers also switch to enforce', () => {
  withDir((dir) => {
    const oc = path.join(dir, 'opencode.json');
    fs.writeFileSync(oc, JSON.stringify({ mcp: { l: { type: 'local', command: ['npx', '-y', 'zn-gate', 'shield', '--shadow', '--', 'npx', '-y', 'my-mcp'] } } }));
    const toml = path.join(dir, 'config.toml');
    fs.writeFileSync(toml, '[mcp_servers.fetch]\ncommand = "npx"\nargs = ["-y", "zn-gate", "shield", "--shadow", "--", "uvx", "mcp-server-fetch"]\n');
    const list = [
      { name: 'OpenCode', id: 'opencode', filePath: oc, key: 'mcp', format: 'opencode-json' },
      { name: 'Codex', id: 'codex', filePath: toml, key: 'mcp_servers', format: 'codex-toml' },
    ];
    const { actions } = configureEnvironments({ envList: list });
    assert.deepEqual(actions.map((a) => [a.status, a.switchedToEnforce]), [['shielded', 1], ['shielded', 1]]);
    assert.deepEqual(JSON.parse(fs.readFileSync(oc, 'utf8')).mcp.l.command, ['npx', '-y', 'zn-gate', 'shield', '--', 'npx', '-y', 'my-mcp']);
    assert.match(fs.readFileSync(toml, 'utf8'), /args = \["-y", "zn-gate", "shield", "--", "uvx", "mcp-server-fetch"\]/);
  });
});
