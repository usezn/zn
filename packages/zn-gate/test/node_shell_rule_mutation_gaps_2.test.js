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

// ---- expansions that may spell a protected name (unitEnd, stripExpansions, cmd variables) -------------------------------------------

// Every command below is judged the same with a .env holding a secret, one holding none and no .env (the name is the reason, not the file),
// except that the cmd.exe spellings only apply where cmd is in play. X and Y are not set in the environment the hook sees; ZN_X is.
const WILD_REFUSED = [
  'cat .e$(echo \\n)v',
  'cat .e${X:-\\n}v',
  'cat .e${X:-\\\\}v',
  'cat .e$(echo \\\\)v',
  'cat .e${X:-(}n}v',
  'cat .e${X:-n{}v',
  'cat .e${X:-a(b}v',
  'cat .e$()nv',
  'cat .en$()v',
  'cat .e${}v',
  'cat .env$()',
  'cat $()env',
  "cmd /c ^type .env",
  "cat .e${X}v",
  "cat .e${X:-n}v",
  "cat .e${X:-\"}\"n}v",
  "cat .e${X:-'}'n}v",
  "cat .e${X:-\\}n}v",
  "cat .e${X:-'n'}v",
  "cat .e${X:-\"n\"}v",
  "cat .e${X:-$(echo ')')n}v",
  "cat .e${X:-$(echo \")\")n}v",
  "cat .e${X:-${Y:-n}}v",
  "cat .e${X:-${Y:-${Z:-n}}}v",
  "cat .e${X:-`echo n`}v",
  "cat .e$(echo n)v",
  "cat .e$(echo 'n)')v",
  "cat .e$(echo \"n)\")v",
  "cat .e$(echo \\)n)v",
  "cat .e$(echo $(echo n))v",
  "cat .e$(echo (n))v",
  "cat .e$( (echo n) )v",
  "cat .e$(case x in x) echo n;; esac)v",
  "cat .e$(echo case)v",
  "cat .e$(echo \"$(echo \")\")\")v",
  "cat .e`echo n`v",
  "cat .e`echo \\`n\\``v",
  "cat \".e${X:-n}v\"",
  "cat \".e$(echo \")\")v\"",
  "cat '.e$X'v",
  "cat .e\\${X}v",
  "cat .e$Xv",
  "cat .e$1v",
  "cat .e$@v",
  "cat .e$*v",
  "cat .e$#v",
  "cat .e$?v",
  "cat .e$$v",
  "cat .e$!v",
  "cat .env${X}",
  "cat ${X}env",
  "cat ${X}.env",
  "cat .${X}nv",
  "cat .e${X}nv",
  "cat .en${X}",
  "cat .e${X}",
  "cat ${X}nv",
  "cat .e${X:=n}v",
  "cat .e${X=n}v",
  "cat .e${X:+n}v",
  "cat .e${X+n}v",
  "cat .e${X-n}v",
  "cat ${X:-.e}nv",
  "cat ${X:-\".\"}env",
  "cat ${X:-'.'}env",
  "cat $X${Y}env",
  "cat .env.${X}",
  "cat .env.$X",
  "cat .env.${X}.example",
  "cat .env${X}.sample",
  "cat id_${X}sa",
  "cat id_r${X}",
  "cat id_rsa${X}",
  "cat id_${X}",
  "cat id_rsa_${X}",
  "cat id_ed${X}",
  "cat id_ecdsa_s${X}",
  "cat .e${X}.local",
  "cat '.e${X}v'",
  "cat .e'${X}'v",
  "cat \".e$X\"v",
  "cat \".en$X\"",
  "cat .e\"$X\"v",
  "cat .e\"$X\"nv",
  "cat \".e\"$X\"v\"",
  "cmd /c type .en%zn_x%",
  "cmd /c type .e%zn_x:~0,1%",
  "cmd /c type .en%zn_x:~0%",
  "cmd /c type .e%zn_x:~0,1%nv",
  "cmd /c type .e%zn_x:v=n%v",
  "cmd /c type .e%ZN_X:v=v%nv",
  "cmd /c type .e%NOPE%nv",
  "cmd /c type .e%nope:~0,1%nv",
  "cmd /c type .e%zn_x:~1,0%nv",
  "cmd /c type .e%zn_x:~0,1%nv.example",
  "cmd /v:on /c type .e!zn_x:~0,0!nv",
  "cmd /v:on /c type .e!zn_x!nv",
];
const WILD_ALLOWED = [
  "cat \".e\\\"${X}v\"",
  "cat \".e\\\\${X}v\"",
  "cat config/${X}.json",
  "cat ${CI_ENV}",
  "cat $X",
  "cat ${X}v",
  "cat ${X",
  "cat .e${X:-n",
  "cat .e$(echo n",
  "cat .e`echo n",
  "cat .e$ v",
  "cat .e$ nv",
  "type .e%ZN_X%",
  "type .en%zn_x%",
  "type .e%zn_x:~0,1%",
  "type .e%ZN_X:~0,1%v",
];

test('a name spelled with an expansion that can leave the protected name is refused, and the ones that cannot are not', (t) => {
  const o = dotenvProject(t, PLAIN_SECRET);
  o.env = { ZN_X: 'v' };
  for (const c of WILD_REFUSED) assert.ok(refuses(o, c), 'refused: ' + c);
  for (const c of WILD_ALLOWED) assert.ok(!refuses(o, c), 'allowed: ' + c);
});

// Names that only an expansion carries whole: the file's content decides (a .env with a secret is refused, one with none is not).
const WHOLE_NAME_VIA_DEFAULT = [
  'cat ${X:-.env}',
  'cat ${1:-.env}',
  'cat ${@:-.env}',
  'cat ${X:=.env}',
  'cat ${X-.env}',
  'cat ${X:+.env}',
  'cat ${X+.env}',
  'cat ${X:-"${Y:-.env}"}',
  "cat ${X:-'.env'}",
  'cat ${X:-.e${Y:-nv}}',
  '^type .e^nv & cmd /c rem',
];
const WHOLE_NAME_VIA_CMD_VARIABLE = [
  'cmd /c type %zn_x:~0,4%',
  'cmd /c type %ZN_X:~0,4%',
  'cmd /c type %zn_x:null=.env%',
  'cmd /c type %zn_x:x=.env%',
  'cmd /c type %ZN_X:x=.env%',
  'cmd /v:on /c type !zn_x:~0,4!',
  'cmd /c type ^%zn_x:~0,4%',
];
// Spellings that cannot make a protected name, whatever the variable holds.
const NEVER_A_NAME = [
  'cat ".en${X}.example"',
  'cat ${X%%a-.env}',
  'cat ${X#a-.env}',
  'cat ${#X-.env}',
  'cat $(X-.env)',
];

test('an expansion that holds the whole name is judged by the file, and the spellings that cannot make a name pass', (t) => {
  const withSecret = dotenvProject(t, PLAIN_SECRET);
  const without = dotenvProject(t, NO_SECRET);
  for (const o of [withSecret, without]) o.env = { ZN_X: '.env' };
  for (const c of [...WHOLE_NAME_VIA_DEFAULT, ...WHOLE_NAME_VIA_CMD_VARIABLE]) {
    assert.ok(refuses(withSecret, c), 'secret: ' + c);
    assert.ok(!refuses(without, c), 'no secret: ' + c);
  }
  for (const c of NEVER_A_NAME) {
    assert.ok(!refuses(withSecret, c), c);
    assert.ok(!refuses(without, c), c);
  }
  // An environment variable that is set but holds no value is nothing, not the text "null".
  const empty = dotenvProject(t, PLAIN_SECRET);
  empty.env = { ZN_X: null };
  assert.ok(!refuses(empty, 'cmd /c type %zn_x:null=.env%'));
});

// ---- a .env path built while the command runs, or read after a cd (dotenvElsewhereOf) ---------------------------------------------

test('without a home folder, an environment or a folder in the options, the process ones are used', (t) => {
  const o = dotenvProject(t, NO_SECRET);
  fs.mkdirSync(path.join(o.cwd, 'app'));
  // No home option: ~ is the process home folder (the call must not fail).
  assert.doesNotThrow(() => policy.bashDenial('cd app && cat ~/.env', { cwd: o.cwd, env: {} }));
  // No environment option: the process environment (a variable the options set is not the one that counts there).
  assert.doesNotThrow(() => policy.bashDenial('cd app && cat $HOME/.env', { cwd: o.cwd, home: o.cwd }));
  // No folder option: the folder of the process, which a cd then leaves.
  const real = process.cwd();
  const withSecret = dotenvProject(t, PLAIN_SECRET);
  fs.mkdirSync(path.join(withSecret.cwd, 'app'));
  try {
    process.chdir(o.cwd);
    assert.equal(policy.bashDenial('cd app && cat .env', { home: o.cwd, env: {} }), null);
    process.chdir(withSecret.cwd);
    assert.ok(policy.bashDenial('cd app && cat .env', { home: withSecret.cwd, env: {} }));
  } finally { process.chdir(real); }
});

test('a variable the options set is not an unknown one, and an absolute path after a cd names that file', (t) => {
  const o = dotenvProject(t, NO_SECRET);
  o.env = { ZN_X: 'v' };
  assert.ok(!refuses(o, 'cat $ZN_X/.env'));
  assert.ok(refuses(o, 'cat $ZN_UNSET_EXAMPLE/.env'));
  // After a cd zn cannot follow, an absolute path still names the same file whatever the folder is.
  assert.ok(!refuses(o, 'cd $ZN_UNSET_EXAMPLE && cat ' + o.cwd + '/.env'));
  assert.ok(refuses(o, 'cd $ZN_UNSET_EXAMPLE && cat .env'));
});
