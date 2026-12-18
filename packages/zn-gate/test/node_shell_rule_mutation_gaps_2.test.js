'use strict';
/* More gaps found by flipping one condition at a time (second pass, on top of node_shell_rule_mutation_gaps.test.js): each test
 * fails when the guard it pins is flipped or dropped. Static policy checks only; fictitious values only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const policy = require('../lib/hooks/policy');
const { tempDir } = require('./helpers/tmp');

function project(t) {
  const dir = tempDir(t, 'zn-gaps2-');
  fs.writeFileSync(path.join(dir, '.env'), 'EXAMPLE_API_KEY=zn-test-fake-value-0000\n');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello\n');
  return { cwd: dir, home: dir, env: {} };
}
const kindOf = (p, o) => { const r = policy.classifyPath(p, o); return r ? r.kind : null; };

// ---- classifyResolved: plugin folders and early returns ---------------------------------------------------------------

test('a plugin cache folder the environment names is agent configuration', (t) => {
  const o = project(t);
  const cache = path.join(o.cwd, 'plugin-cache-example');
  const env = { CLAUDE_CODE_PLUGIN_CACHE_DIR: cache };
  assert.equal(kindOf(path.join(cache, 'demo', 'hook.js'), { ...o, env }), 'agent_config');
  assert.equal(kindOf(cache, { ...o, env }), 'agent_config');
  assert.equal(kindOf(path.join(o.cwd, 'plugin-cache-other', 'hook.js'), { ...o, env }), null);
  assert.equal(kindOf(path.join(cache, 'demo', 'hook.js'), o), null);
});

test('with a relative HOME the real home folder plugins are still agent configuration', (t) => {
  const o = project(t);
  let real;
  try { real = os.userInfo().homedir; } catch (_) { return; }
  if (!real || !path.isAbsolute(real)) return;
  const rel = { cwd: o.cwd, home: 'relative-home-example', env: {} };
  assert.equal(kindOf(path.join(real, '.claude', 'plugins', 'demo', 'hook.js'), rel), 'agent_config');
  assert.equal(kindOf(path.join(real, '.zn', 'vault.json'), rel), 'zn_state');
});

test('a public key in a credential folder is not a credential, a private key is', (t) => {
  const o = project(t);
  assert.equal(kindOf('~/.ssh/id_rsa.pub', o), null);
  assert.equal(kindOf('~/.ssh/id_rsa', o), 'credential');
});

// ---- Windows-only guards (the platform is simulated, as the other Windows tests do) -------------------------------------

function onPlatform(name, fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: name, configurable: true });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

test('a Windows device path that names no drive is classified as unresolved', (t) => {
  const o = project(t);
  onPlatform('win32', () => {
    assert.equal(kindOf('\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\notes.txt', o), 'unresolved');
    assert.equal(kindOf('\\\\.\\PhysicalDrive0', o), 'unresolved');
    assert.notEqual(kindOf('\\\\.\\NUL', o), 'unresolved');
  });
  assert.notEqual(kindOf('notes.txt', o), 'unresolved');
});

// ---- ".." through a link, short names, brace depth ----------------------------------------------------------------------

test('".." after a link is applied to where the link leads', (t) => {
  const o = project(t);
  const skills = path.join(o.cwd, '.agents', 'skills');
  fs.mkdirSync(skills, { recursive: true });
  try { fs.symlinkSync(skills, path.join(o.cwd, 'ag')); } catch (_) { return; }
  // ag/../hooks.json is .agents/hooks.json, not hooks.json in the project root.
  assert.equal(kindOf('ag/../hooks.json', o), 'agent_config');
  assert.equal(kindOf('ag/hooks.json', o), null);
  assert.equal(kindOf('hooks.json', o), null);
});

test('a short (8.3) name that may stand for a .env file is refused, by itself or in a glob', (t) => {
  const o = project(t);
  onPlatform('win32', () => {
    assert.equal(kindOf('ENV~1', o), 'credential');
    assert.equal(kindOf('sub/ENV~1', o), 'credential');
    assert.equal(kindOf('PROGRA~1/.env*', o), 'credential');
    assert.equal(kindOf('PROGRA~1/notes.txt', o), null);
  });
});

test('a brace word of eight lists is listed and one of nine is too deep', () => {
  const list = (n) => 'x' + '{a,b}'.repeat(n);
  assert.equal(policy.expandBraces(list(8), 4096).length, 256);
  assert.equal(policy.expandBraces(list(9), 4096), null);
});

// ---- env-file option words (envFileValueWords) --------------------------------------------------------------------------

function dotenvProject(t, content) {
  const dir = tempDir(t, 'zn-gaps2-env-');
  if (content !== null) fs.writeFileSync(path.join(dir, '.env'), content);
  return { cwd: dir, home: dir, env: {} };
}
const PLAIN_SECRET = 'EXAMPLE_API_KEY=zn-test-fake-value-0000\n';
const NO_SECRET = '# nothing here\n';
const refuses = (o, c) => Boolean(policy.bashDenial(c, o));

// A .env that holds no plain secret may be loaded by a runner (the read is judged by its content); one that holds a secret may not.
const LOADS = [
  'dotenvx run -- printenv',
  'dotenvx get',
  'dotenvx keypair',
  'sudo dotenvx run -- printenv',
  'env EXAMPLE_VAR=1 dotenvx run -- printenv',
  'nice dotenv -- printenv',
  'dotenv -e other.env -- true && dotenv -- printenv',
  'dotenvx run -f other.env -- true; dotenvx run -- printenv',
  'dotenvx --version; dotenvx run -- printenv',
  'dotenv -e .env -- printenv',
  'dotenv -f .env -- printenv',
  'dotenv -e=.env -- printenv',
  'dotenvx run -f .env -- printenv',
  'dotenvx run --env-file=.env -- printenv',
  'dotenvx run --env-file .env -- printenv',
  'pnpm dlx dotenvx run -- env',
  'pnpm dlx dotenv -e .env -- env',
  'npx dotenv -e .env -- env',
  'npm exec dotenvx run -f .env',
  'node --env-file=.env app.js',
  'node --env-file .env app.js',
  'node app.js --env-file=.env',
  'docker run --env-file .env img',
  'echo dotenv -e .env',
  'dotenv -e ; echo .env',
];
const NO_LOAD = ['dotenvx ls', 'dotenvx help', 'dotenvx --version', 'dotenvx --help run', 'pnpm install dotenvx'];
// The program text of a wrapped command is not an env-file option: its .env stays an unproven write even when the file has no secret.
const WRAPPED = [
  'node x--env-file=.env app.js',
  'dotenv -- node -e .env',
  'dotenv -e other.env -- node app.js -f .env',
  'dotenvx run -- node app.js -f .env',
  'dotenv -- node app.js --env-file=.env',
];

test('a dotenv runner or an env-file option loads .env: refused with a secret in it, passing with none', (t) => {
  const withSecret = dotenvProject(t, PLAIN_SECRET);
  const without = dotenvProject(t, NO_SECRET);
  for (const c of LOADS) {
    assert.ok(refuses(withSecret, c), 'secret: ' + c);
    assert.ok(!refuses(without, c), 'no secret: ' + c);
  }
  for (const c of NO_LOAD) {
    assert.ok(!refuses(withSecret, c), 'loads nothing: ' + c);
    assert.ok(!refuses(without, c), 'loads nothing: ' + c);
  }
  for (const c of WRAPPED) {
    assert.ok(refuses(withSecret, c), 'wrapped, secret: ' + c);
    assert.ok(refuses(without, c), 'wrapped, no secret: ' + c);
  }
});

// ---- glued and colon forms (withGluedDotenvReadings and the PowerShell path operands) -------------------------------------------

test('a name glued to an option, a sed write or a PowerShell path helper is read as the file it names', (t) => {
  const o = dotenvProject(t, PLAIN_SECRET);
  fs.mkdirSync(path.join(o.cwd, 'app'));
  fs.writeFileSync(path.join(o.cwd, 'app', 'notes.txt'), 'hello\n');
  for (const c of [
    "sed -n 'w.env' app/notes.txt",
    'sed -n w.env app/notes.txt',
    'sed -n W./.env app/notes.txt',
    "sed -n 's/a/b/w.env' app/notes.txt",
    "sed -n 's|a|b|gw.env' app/notes.txt",
    'sort -o.env app/notes.txt',
    'sort -o./.env app/notes.txt',
    'docker run -v ./.env:/app/e:rw img',
    'docker run --mount source=./.env,target=/x img',
    'Resolve-Path .\\.env',
    'gc (Resolve-Path .\\.env)',
    'convert-path .\\.env',
    "[IO.File]::ReadAllText('.\\.env')",
  ]) assert.ok(refuses(o, c), c);
  // The same shapes with a name that is not a dotenv file pass, whatever the glued part is.
  for (const c of [
    'sort -o./notes.txt app/notes.txt',
    "sed -n 'wx.env' app/notes.txt",
    "sed -n 'ww.env' app/notes.txt",
    "sed -n 's/a/b/w./notes.txt' app/notes.txt",
    'docker run -v ./notes.txt:/app/e img',
    'docker run -e A=b img',
    'git log -o.env',
    "[IO.File]::ReadAllText('.\\app\\notes.txt')",
  ]) assert.ok(!refuses(o, c), c);
});
