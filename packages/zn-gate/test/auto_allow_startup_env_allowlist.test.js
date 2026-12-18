'use strict';

process.env.ZN_STATS = 'off';

// Auto-allow keeps its answer only when every `env` name in the agent's settings is on the allowlist of names known not to change
// how a program starts. Each family of startup variables, and any unknown name, makes it ask. Static checks only: nothing here runs
// a command; the settings files, values and the call are fictitious.

const nodeTest = require('node:test');
const ON_WINDOWS = process.platform === 'win32';
const test = (name, fn) => nodeTest(name, { skip: ON_WINDOWS && 'auto-allow is not supported on Windows (no /bin or /usr/bin)' }, fn);
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const adapter = require('../lib/agents/claude-code');
const runner = require('../lib/hooks/runner');
const autoAllow = require('../lib/hooks/auto-allow');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');

const ALLOW = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
const CAT = fs.existsSync('/usr/bin/cat') ? '/usr/bin/cat' : '/bin/cat';

function setup(t) {
  const home = tempDir(t, 'zn-envallow-');
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  fs.writeFileSync(path.join(home, '.zn', 'config.json'), JSON.stringify({ hooks: { autoAllow: true } }));
  const cwd = path.join(home, 'proj');
  fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'README.md'), 'hello\n');
  const prev = { ZN_HOME: process.env.ZN_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  delete process.env.CLAUDE_CONFIG_DIR;
  process.env.ZN_HOME = path.join(home, '.zn');
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });
  return { home, cwd, file: path.join(cwd, '.claude', 'settings.json') };
}

const call = (cwd) => ({ session_id: 'sess-1', cwd, permission_mode: 'default', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: CAT + ' README.md', description: 'x' } });
const answer = async (s) => (await runner.handle(adapter, call(s.cwd), { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', home: s.home })).output;
const withEnv = (s, env) => fs.writeFileSync(s.file, JSON.stringify({ env }));

// One or more names per family; values are placeholders (paths under /opt/example, documentation-only names).
const FAMILIES = {
  'dynamic loader': ['LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT', 'DYLD_INSERT_LIBRARIES', 'DYLD_FRAMEWORK_PATH'],
  'C library tuning and allocator': ['GLIBC_TUNABLES', 'MALLOC_CHECK_', 'MALLOC_ARENA_MAX', 'MALLOC_PERTURB_'],
  'C library lookup paths': ['GCONV_PATH', 'LOCPATH', 'NLSPATH', 'TZDIR', 'HOSTALIASES', 'RESOLV_HOST_CONF', 'RESOLV_MULTI'],
  'shell startup': ['BASH_ENV', 'ENV', 'PROMPT_COMMAND', 'SHELLOPTS', 'BASHOPTS', 'IFS', 'CDPATH', 'ZDOTDIR', 'BASH_FUNC_demo%%'],
  'interpreter startup': ['NODE_OPTIONS', 'NODE_PATH', 'PYTHONSTARTUP', 'PYTHONPATH', 'PYTHONINSPECT', 'PERL5OPT', 'PERL5LIB', 'RUBYOPT', 'RUBYLIB'],
  'program options and parsing': ['POSIXLY_CORRECT', 'GREP_OPTIONS', 'TMPDIR'],
  'pagers and git': ['PAGER', 'LESSOPEN', 'GIT_PAGER', 'GIT_CONFIG_COUNT', 'GIT_SSH_COMMAND', 'GIT_EXTERNAL_DIFF'],
};

for (const [family, names] of Object.entries(FAMILIES)) {
  test('startup variables (' + family + ') make auto-allow ask, naming the variable', async (t) => {
    const s = setup(t);
    for (const name of names) {
      withEnv(s, { NO_COLOR: '1', [name]: '/opt/example/value' });
      assert.equal(await answer(s), null, name);
      const why = autoAllow.startupEnvRefusal(s.cwd, s.home);
      assert.ok(why && why.includes(name) && why.includes('changes how even a read-only program starts'), name + ': ' + why);
    }
  });
}

test('an unknown name makes auto-allow ask and says it is not on the list', async (t) => {
  const s = setup(t);
  for (const name of ['EXAMPLE_FLAG', 'MY_REGION', 'FOO', 'LS_COLORS', 'GREP_COLOR', 'SHELL', 'PATH', 'HOME', 'EDITOR', 'X']) {
    withEnv(s, { NO_COLOR: '1', [name]: 'example' });
    assert.equal(await answer(s), null, name);
    assert.match(autoAllow.startupEnvRefusal(s.cwd, s.home), new RegExp('sets ' + name + ', which is not on the list'), name);
  }
});

test('names are judged in upper case, and only the exact upper-case spelling is on the allowlist', async (t) => {
  const s = setup(t);
  for (const name of ['ld_preload', 'Ld_Preload', 'glibc_tunables', 'bash_env']) {
    withEnv(s, { [name]: '/opt/example/value' });
    assert.match(autoAllow.startupEnvRefusal(s.cwd, s.home), /changes how even a read-only program starts/, name);
  }
  for (const name of ['no_color', 'http_proxy', 'Term']) {
    withEnv(s, { [name]: '1' });
    assert.match(autoAllow.startupEnvRefusal(s.cwd, s.home), /not on the list/, name);
    assert.equal(await answer(s), null, name);
  }
});

test('names on the allowlist keep the auto-allow', async (t) => {
  const s = setup(t);
  const env = {
    TERM: 'xterm-256color', COLORTERM: 'truecolor', NO_COLOR: '1', FORCE_COLOR: '0', CLICOLOR: '1', COLUMNS: '120', LINES: '40', CI: 'true',
    HTTP_PROXY: 'http://proxy.example.com:3128', HTTPS_PROXY: 'http://proxy.example.com:3128', NO_PROXY: 'localhost', ALL_PROXY: 'socks5://proxy.example.com:1080',
    NODE_EXTRA_CA_CERTS: '/opt/example/ca.pem', BASH_DEFAULT_TIMEOUT_MS: '60000', BASH_MAX_TIMEOUT_MS: '600000', BASH_MAX_OUTPUT_LENGTH: '30000',
    MAX_THINKING_TOKENS: '1024', MAX_MCP_OUTPUT_TOKENS: '25000', MCP_TIMEOUT: '10000', MCP_TOOL_TIMEOUT: '10000', USE_BUILTIN_RIPGREP: '1',
    CLOUD_ML_REGION: 'example', GOOGLE_APPLICATION_CREDENTIALS: '/opt/example/creds.json',
    ANTHROPIC_MODEL: 'example-model', ANTHROPIC_BASE_URL: 'https://api.example.com', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CONFIG_DIR: '/opt/example/cfg',
    DISABLE_TELEMETRY: '1', OTEL_METRICS_EXPORTER: 'none', AWS_REGION: 'example', AWS_PROFILE: 'example', VERTEX_REGION_CLAUDE_EXAMPLE: 'example',
    LANG: 'en_US.UTF-8', LC_ALL: 'C', LC_CTYPE: 'C.UTF-8', LC_MESSAGES: 'POSIX', LANGUAGE: 'en_US:en', TZ: 'Europe/Madrid',
  };
  withEnv(s, env);
  assert.equal(autoAllow.startupEnvRefusal(s.cwd, s.home), null);
  assert.deepEqual(await answer(s), ALLOW);
  withEnv(s, { TZ: 'UTC' });
  assert.deepEqual(await answer(s), ALLOW, 'TZ UTC');
  withEnv(s, {});
  assert.deepEqual(await answer(s), ALLOW, 'empty env');
});

test('locale and time zone values with a path, or not a string, make auto-allow ask', async (t) => {
  const s = setup(t);
  const bad = [
    ['LANG', '/opt/example/locale'], ['LANG', '../../opt/example'], ['LC_ALL', 'en_US/../../x'], ['LC_CTYPE', './x'], ['LANGUAGE', 'en/../x'],
    ['LANG', 1], ['LC_ALL', null], ['LANG', 'x'.repeat(65)],
    ['TZ', '/opt/example/zoneinfo/X'], ['TZ', ':/opt/example/X'], ['TZ', 'Europe/../../opt/example'], ['TZ', ':Europe/Madrid'], ['TZ', 5], ['TZ', 'a/b/c/d/e'],
  ];
  for (const [name, value] of bad) {
    withEnv(s, { [name]: value });
    assert.equal(await answer(s), null, name + '=' + JSON.stringify(value));
    assert.match(autoAllow.startupEnvRefusal(s.cwd, s.home), new RegExp('sets ' + name + ', which is not on the list'), name + '=' + JSON.stringify(value));
  }
});

test('one unknown name among allowed ones is enough to ask', async (t) => {
  const s = setup(t);
  withEnv(s, { NO_COLOR: '1', AWS_REGION: 'example', ANTHROPIC_MODEL: 'example-model', EXAMPLE_FLAG: '1', TERM: 'dumb' });
  assert.equal(await answer(s), null);
  assert.match(autoAllow.startupEnvRefusal(s.cwd, s.home), /EXAMPLE_FLAG/);
});
