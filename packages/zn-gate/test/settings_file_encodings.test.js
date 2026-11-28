'use strict';

// Agent settings files saved by a Windows editor as UTF-16 (with or without a byte order mark) or with a NUL byte:
// zn says so in plain words and never changes them (B-8732, B-8733, B-8736), and wrap-mcp keeps CRLF (B-8735).
// Every file is made up in a temporary folder.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getAdapter } = require('../lib/agents');
const { listHooks, report } = require('../lib/hooks-list');
const { check } = require('../lib/check');
const { dispatch } = require('../lib/broker/cli');
const init = require('../lib/init');
const { tempDir } = require('./helpers/tmp');
const { hookTimeoutMs } = require('./helpers/time_budget');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// text -> the bytes an editor would save in each encoding
const ENCODINGS = {
  'UTF-16 LE with BOM': (s) => Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(s, 'utf16le')]),
  'UTF-16 BE with BOM': (s) => Buffer.concat([Buffer.from([0xFE, 0xFF]), Buffer.from(s, 'utf16le').swap16()]),
  'UTF-16 LE without BOM': (s) => Buffer.from(s, 'utf16le'),
  'UTF-8 with a trailing NUL': (s) => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]),
};

const PLAIN = /is saved as UTF-16 \(or contains a NUL byte\)/;
const noJsonWord = (s) => assert.doesNotMatch(s, /not valid JSON|at line/);

function home(t) {
  const h = tempDir(t, 'zn-enc-home-');
  return { home: h, env: { HOME: h, USERPROFILE: h, PATH: process.env.PATH }, cwd: tempDir(t, 'zn-enc-cwd-') };
}

async function run(s, group, args) {
  let stdout = '';
  let stderr = '';
  const code = await dispatch(group, args, { human: true, stdout: { write: (x) => { stdout += x; } }, stderr: { write: (x) => { stderr += x; } }, env: s.env, home: s.home, cwd: s.cwd });
  return { code, stdout, stderr };
}

for (const [label, enc] of Object.entries(ENCODINGS)) {
  test('B-8732 ' + label + ': check --hooks, hooks install and hooks uninstall say it plainly and leave the file alone', async (t) => {
    const s = home(t);
    const adapter = getAdapter('claude-code');
    adapter.install({ scope: 'user', home: s.home, env: s.env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false });
    const file = adapter.settingsFile({ home: s.home, env: s.env, scope: 'user' });
    fs.writeFileSync(file, enc(fs.readFileSync(file, 'utf8')));
    const before = sha(file);

    let out = '';
    const code = report(listHooks({ home: s.home, env: s.env, cwd: s.cwd }), (x) => { out += x; });
    assert.equal(code, 1);
    assert.match(out, PLAIN);
    assert.match(out, /Save|save the file as UTF-8/);
    noJsonWord(out);

    for (const action of ['install', 'uninstall']) {
      const r = await run(s, 'hooks', [action, 'claude-code']);
      assert.equal(r.code, 1, action);
      assert.match(r.stderr, PLAIN, action);
      assert.match(r.stderr, /Save it as UTF-8 in your editor, then/, action);
      noJsonWord(r.stderr);
    }
    assert.equal(sha(file), before);
  });

  test('B-8733 ' + label + ': hooks uninstall opencode does not say Removed for a plugin file it did not change; check flags it', async (t) => {
    const s = home(t);
    const adapter = getAdapter('opencode');
    adapter.install({ scope: 'user', home: s.home, env: s.env, mcp: false });
    const file = adapter.pluginPath({ home: s.home, env: s.env });
    fs.writeFileSync(file, enc(fs.readFileSync(file, 'utf8')));
    const before = sha(file);

    const r = await run(s, 'hooks', ['uninstall', 'opencode']);
    assert.notEqual(r.code, 0);
    assert.doesNotMatch(r.stdout, /Removed/);
    assert.match(r.stderr, PLAIN);
    assert.match(r.stderr, /did not remove it/);
    assert.equal(fs.existsSync(file), true);
    assert.equal(sha(file), before);

    const inst = await run(s, 'hooks', ['install', 'opencode']);
    assert.notEqual(inst.code, 0);
    assert.equal(sha(file), before);

    const res = (await check({ home: s.home, env: s.env, cwd: s.cwd, hookTimeoutMs: hookTimeoutMs() })).results.find((x) => x.id === 'opencode');
    assert.notEqual(res.state, 'protected');
    assert.match(res.problem, PLAIN);
  });

  test('B-8736 ' + label + ': an unreadable Codex config.toml is named, not rewritten, and check does not say OK', async (t) => {
    const s = home(t);
    const codex = getAdapter('codex');
    codex.install({ scope: 'user', home: s.home, env: s.env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false });
    const hooksFile = codex.hooksFile({ home: s.home, env: s.env });
    const config = path.join(path.dirname(hooksFile), 'config.toml');
    const toml = '[mcp_servers.demo]\ncommand = "example-server"\nargs = ["--flag"]\n\n[hooks.state.' + JSON.stringify(hooksFile + ':pre_tool_use:0:0') + ']\nenabled = false\n';
    fs.writeFileSync(config, enc(toml));
    const before = sha(config);

    const envList = [{ name: 'Codex', id: 'codex', filePath: config, format: 'codex-toml', scope: 'user' }];
    const r = init.configureEnvironments({ envList });
    const a = r.actions.find((x) => x.env === 'Codex');
    assert.equal(a.status, 'manual_required');
    assert.match(a.error, PLAIN);
    assert.equal(sha(config), before);
    assert.deepEqual(fs.readdirSync(path.dirname(config)).filter((f) => /\.bak/.test(f)), []);

    const res = (await check({ home: s.home, env: s.env, cwd: s.cwd, hookTimeoutMs: hookTimeoutMs() })).results.find((x) => x.id === 'codex');
    assert.equal(res.state, 'not-protected');
    assert.match(res.problem, PLAIN);
    assert.match(res.problem, /cannot read it/);
  });

  test('B-8732 ' + label + ': init --wrap-mcp names a JSON MCP config it cannot read and leaves it alone', (t) => {
    const s = home(t);
    const file = path.join(s.home, 'mcp.json');
    fs.writeFileSync(file, enc('{"mcpServers":{"demo":{"command":"example-server","args":[]}}}\n'));
    const before = sha(file);
    const r = init.configureEnvironments({ envList: [{ name: 'Example', id: 'example', filePath: file, key: 'mcpServers', format: 'mcpServers-json', scope: 'user' }] });
    const a = r.actions.find((x) => x.env === 'Example');
    assert.equal(a.status, 'manual_required');
    assert.match(a.error, PLAIN);
    noJsonWord(a.error);
    assert.equal(sha(file), before);
  });
}

test('B-8735 init --wrap-mcp keeps CRLF in a JSON MCP config (and LF stays LF)', (t) => {
  const s = home(t);
  for (const eol of ['\r\n', '\n']) {
    const file = path.join(s.home, 'mcp-' + (eol === '\n' ? 'lf' : 'crlf') + '.json');
    const text = ['{', '  "mcpServers": {', '    "demo": {', '      "command": "example-server",', '      "args": []', '    }', '  }', '}', ''].join(eol);
    fs.writeFileSync(file, text);
    const r = init.configureEnvironments({ envList: [{ name: 'Example', id: 'example', filePath: file, key: 'mcpServers', format: 'mcpServers-json', scope: 'user' }] });
    assert.equal(r.actions.find((x) => x.env === 'Example').status, 'shielded');
    const out = fs.readFileSync(file, 'utf8');
    assert.match(out, /shield/);
    if (eol === '\r\n') assert.equal(out.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF');
    else assert.equal(out.includes('\r'), false);
    assert.ok(out.endsWith(eol));
  }
});

test('B-8735 init --wrap-mcp keeps CRLF and the BOM in an OpenCode config', (t) => {
  const s = home(t);
  const file = path.join(s.home, 'opencode.json');
  fs.writeFileSync(file, '﻿' + '{\r\n  "mcp": {\r\n    "demo": { "type": "local", "command": ["example-server"] }\r\n  }\r\n}\r\n');
  init.configureEnvironments({ envList: [{ name: 'OpenCode', id: 'opencode', filePath: file, key: 'mcp', format: 'opencode-json', scope: 'user' }] });
  const out = fs.readFileSync(file, 'utf8');
  assert.ok(out.startsWith('﻿'));
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false);
});
