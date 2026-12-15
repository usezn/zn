'use strict';
// Every refusal of the config readers reaches `zn audit` as a parse finding (ZNA020), never as a clean run.
// Fictitious values only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');

function auditJson(t, rel, content) {
  const dir = tempDir(t, 'zn-audit-parse-');
  const abs = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  const r = spawnSync(process.execPath, [CLI, 'audit', dir, '--format', 'json'], { encoding: 'utf8' });
  return JSON.parse(r.stdout);
}

const TOML_REFUSED = {
  'a duplicate key': 'model = "a"\nmodel = "b"\n',
  'a table defined twice': '[mcp_servers.x]\ncommand = "a"\n[mcp_servers.x]\nargs = []\n',
  'a table over a value': 'a = 1\n[a]\nx = 1\n',
  'an inline table extended later': 'a = { x = 1 }\n[a]\ny = 2\n',
  'a static array extended later': 'a = [1]\n[[a]]\nx = 1\n',
  'a number with a leading zero': 'timeout = 012\n',
  'a number with a double underscore': 'timeout = 1__0\n',
  'a float without a leading digit': 'x = .5\n',
  'a date that does not exist': 'd = 2023-02-29\n',
  'a control character in a string': 'a = "x\u0001y"\n',
  'an unknown escape': 'command = "a\\qb"\n',
  'an escaped command in a multi-line string with a bad escape': 'command = """\\u0063url \\q"""\n',
};

for (const [what, src] of Object.entries(TOML_REFUSED)) {
  test('audit: ' + what + ' in .codex/config.toml is a parse finding', (t) => {
    const j = auditJson(t, '.codex/config.toml', src);
    const f = j.findings.filter((x) => x.id === 'ZNA020' && x.file === '.codex/config.toml');
    assert.equal(f.length, 1, JSON.stringify(j.findings.map((x) => x.id)));
    assert.match(f[0].detail, /TOML error/);
  });
}

const JSONC_REFUSED = {
  'an empty object with a comma': '{,}',
  'an empty array with a comma': '{"mcpServers": {"a": {"args": [,]}}}',
  'an unterminated block comment': '{"mcpServers": {}} /* x',
};

for (const [what, src] of Object.entries(JSONC_REFUSED)) {
  test('audit: ' + what + ' in .mcp.json is a parse finding', (t) => {
    const j = auditJson(t, '.mcp.json', src);
    const f = j.findings.filter((x) => x.id === 'ZNA020' && x.file === '.mcp.json');
    assert.equal(f.length, 1, JSON.stringify(j.findings.map((x) => x.id)));
    assert.match(f[0].detail, /JSON error/);
  });
}

test('audit: the line of a JSON parse finding is the line of the error', (t) => {
  const j = auditJson(t, '.mcp.json', '{\n  "mcpServers": {},\n  "x": NaN\n}\n');
  const f = j.findings.find((x) => x.id === 'ZNA020' && x.file === '.mcp.json');
  assert.ok(f);
  assert.equal(f.line, 3);
});

test('audit: a valid config with the same shapes written the allowed way raises no parse finding', (t) => {
  const j = auditJson(t, '.codex/config.toml', 'model = "a"\n[mcp_servers.x]\ncommand = """\\u0063at\\""" y"""\n[mcp_servers.x.env]\nK = "v"\n[mcp_servers.y]\nargs = [1, 2,]\n');
  assert.deepEqual(j.findings.filter((x) => x.id === 'ZNA020'), []);
});
