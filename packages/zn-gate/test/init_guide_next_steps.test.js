'use strict';

// zn-gate init (lib/init-guide.js): the next-step lines it prints, line by line, on three fake machines run from a
// temporary copy (npx): a fresh machine with npm on PATH and no zn-gate yet, a machine whose Node.js comes from nvm
// (npm and the global install both live under ~/.nvm), and a machine with no npm on PATH. Programs are empty files
// in temporary folders and every step is run by a fake, so nothing is installed or started.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { guide, _internal } = require('../lib/init-guide');
const { tempDir } = require('./helpers/tmp');
const { winCmd } = require('./helpers/wincmd');

const VERSION = require('../package.json').version;
const isWin = process.platform === 'win32';
const FLAGS = _internal.NPM_NETWORK_FLAGS.join(' ');

// A home with Claude Code and Codex CLI just installed, and nothing of zn set up.
function machine(t, pathDirs = [], extraEnv = {}) {
  const home = tempDir(t, 'zn-next-home-');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  const env = { HOME: home, PATH: pathDirs.join(path.delimiter), XDG_CONFIG_HOME: path.join(home, '.config'), ...extraEnv };
  return { home, env, cwd: tempDir(t, 'zn-next-cwd-'), claude: null, ancestry: () => null };
}

// An empty npm in `bin` (npm.cmd on Windows), found the way init finds it: by absolute path from the PATH of `env`.
function fakeNpm(bin, env) {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, isWin ? 'npm.cmd' : 'npm'), '');
  const npm = _internal.findProgram('npm', env);
  assert.equal(npm, path.join(bin, isWin ? 'npm.cmd' : 'npm'), 'the fake npm is the one on the fake PATH');
  return npm;
}

// Where `npm install -g` puts the zn command under a given global prefix.
const znUnder = (prefix) => (isWin ? path.join(prefix, 'zn.cmd') : path.join(prefix, 'bin', 'zn'));

async function render(m, { interactive, global }) {
  let text = '';
  const asked = [];
  const ran = [];
  const opts = {
    ...m, nodeVersion: '22.0.0', temporary: true, stdin: { isTTY: interactive }, write: (x) => { text += x; },
    confirm: async (q) => { asked.push(q); return true; },
    run: (step) => { ran.push(step.run); return { ok: true }; },
  };
  if (global !== undefined) opts.global = global;
  const code = await guide(opts);
  return { code, text, lines: text.split('\n'), asked, ran };
}

// The lines between "Run them in your own terminal:" and the final check, without the blank ones.
function printedSteps(lines) {
  const from = lines.indexOf('Run them in your own terminal:');
  const to = lines.findIndex((l) => l.startsWith('Then check that it works:'));
  assert.ok(from >= 0 && to > from, 'the printed steps are there');
  return lines.slice(from + 1, to).filter((l) => l.trim());
}

const MARKET = 'usezn/zn#plugin-v' + require('../package.json').version;
const CLAUDE_TYPED = '  in Claude Code, type /plugin marketplace add ' + MARKET + ' and then /plugin install zn-gate@usezn';

test('fresh machine, no terminal: the global install, then each agent, then the check', async (t) => {
  const bin = tempDir(t, 'zn-next-npm-');
  const m = machine(t, [bin]);
  const npm = fakeNpm(bin, m.env);
  const { code, lines, asked, ran } = await render(m, { interactive: false, global: { npm, prefix: path.dirname(bin), zn: znUnder(path.dirname(bin)) } });
  assert.equal(code, 1);
  assert.deepEqual(asked, []);
  assert.deepEqual(ran, []);
  assert.deepEqual(printedSteps(lines), [
    '  npm install -g zn-gate@' + VERSION,
    CLAUDE_TYPED,
    winCmd('  zn hooks install codex'),
  ]);
  assert.ok(lines.includes(winCmd('Then check that it works: `npx -y zn-gate check`')));
  assert.ok(lines.includes('This is not an interactive terminal, so zn only prints the steps. Nothing was changed.'));
});

test('fresh machine, in a terminal: one question per step, in order, and the programs run by absolute path', async (t) => {
  const bin = tempDir(t, 'zn-next-npm-');
  const m = machine(t, [bin]);
  const npm = fakeNpm(bin, m.env);
  const zn = znUnder(path.dirname(bin));
  const { lines, asked, ran } = await render(m, { interactive: true, global: { npm, prefix: path.dirname(bin), zn } });
  assert.deepEqual(asked, [
    'install zn-gate ' + VERSION + ' for your user: run `npm install -g ' + FLAGS + ' zn-gate@' + VERSION + '`?',
    winCmd('  install zn\'s hooks for Codex CLI: run `zn hooks install codex`?'),
  ]);
  assert.deepEqual(ran, [
    [npm, ['install', '-g', ..._internal.NPM_NETWORK_FLAGS, 'zn-gate@' + VERSION]],
    [zn, ['hooks', 'install', 'codex']],
  ]);
  // Claude Code has no claude command here: its step is a line to type in Claude Code, under its name.
  const cc = lines.indexOf('Claude Code:');
  assert.ok(cc >= 0);
  assert.equal(lines[cc + 1], '  do this yourself: in Claude Code, type /plugin marketplace add ' + MARKET + ' and then /plugin install zn-gate@usezn');
  assert.ok(lines.includes('Codex CLI:'));
});

test('Node.js from nvm, no terminal: the same next steps, with npm found under ~/.nvm', async (t) => {
  const m = machine(t);
  const prefix = path.join(m.home, '.nvm', 'versions', 'node', 'v22.11.0');
  const bin = isWin ? prefix : path.join(prefix, 'bin');
  m.env.PATH = bin;
  m.env.NVM_DIR = path.join(m.home, '.nvm');
  const npm = fakeNpm(bin, m.env);
  const { lines, ran } = await render(m, { interactive: false, global: { npm, prefix, zn: znUnder(prefix) } });
  assert.deepEqual(ran, []);
  assert.deepEqual(printedSteps(lines), [
    '  npm install -g zn-gate@' + VERSION,
    CLAUDE_TYPED,
    winCmd('  zn hooks install codex'),
  ]);
  assert.doesNotMatch(lines.join('\n'), /sudo/);
});

test('Node.js from nvm, in a terminal: npm and zn run from the nvm folder, no administrator step', async (t) => {
  const m = machine(t);
  const prefix = path.join(m.home, '.nvm', 'versions', 'node', 'v22.11.0');
  const bin = isWin ? prefix : path.join(prefix, 'bin');
  m.env.PATH = bin;
  m.env.NVM_DIR = path.join(m.home, '.nvm');
  const npm = fakeNpm(bin, m.env);
  const zn = znUnder(prefix);
  const { text, asked, ran } = await render(m, { interactive: true, global: { npm, prefix, zn } });
  assert.equal(asked.length, 2);
  assert.equal(asked[0], 'install zn-gate ' + VERSION + ' for your user: run `npm install -g ' + FLAGS + ' zn-gate@' + VERSION + '`?');
  assert.deepEqual(ran.map((r) => r[0]), [npm, zn]);
  for (const file of ran.map((r) => r[0])) assert.ok(file.startsWith(prefix + path.sep), file + ' is under the nvm folder');
  assert.doesNotMatch(text, /sudo|npm config set prefix/);
});

test('Node.js from nvm with zn-gate already installed there: no npm step, the hooks step uses that zn', async (t) => {
  const m = machine(t);
  const prefix = path.join(m.home, '.nvm', 'versions', 'node', 'v22.11.0');
  const bin = isWin ? prefix : path.join(prefix, 'bin');
  m.env.PATH = bin;
  const npm = fakeNpm(bin, m.env);
  const zn = znUnder(prefix);
  const global = { npm, prefix, zn, version: VERSION };
  const printed = await render(m, { interactive: false, global });
  assert.deepEqual(printedSteps(printed.lines), [CLAUDE_TYPED, winCmd('  zn hooks install codex')]);
  const asked = await render(m, { interactive: true, global });
  assert.deepEqual(asked.asked, [winCmd('  install zn\'s hooks for Codex CLI: run `zn hooks install codex`?')]);
  assert.deepEqual(asked.ran, [[zn, ['hooks', 'install', 'codex']]]);
});

test('no npm on PATH, no terminal: a plain npm line comes first, then each agent', async (t) => {
  const empty = tempDir(t, 'zn-next-nonpm-');
  const m = machine(t, [empty]);
  assert.equal(_internal.findProgram('npm', m.env), null);
  // No `global` is given: init looks for npm on the fake PATH itself and finds none.
  const { code, lines, ran } = await render(m, { interactive: false });
  assert.equal(code, 1);
  assert.deepEqual(ran, []);
  assert.deepEqual(printedSteps(lines), [
    '  npm install -g zn-gate',
    CLAUDE_TYPED,
    winCmd('  zn hooks install codex'),
  ]);
});

test('no npm on PATH, in a terminal: nothing is asked or run, and each line says what to do later', async (t) => {
  const empty = tempDir(t, 'zn-next-nonpm-');
  const m = machine(t, [empty]);
  const { code, lines, asked, ran } = await render(m, { interactive: true });
  assert.equal(code, 1);
  assert.deepEqual(asked, []);
  assert.deepEqual(ran, []);
  assert.ok(lines.includes('First, install zn-gate for your user: npm install -g zn-gate'));
  const cx = lines.indexOf('Codex CLI:');
  assert.ok(cx >= 0);
  assert.equal(lines[cx + 1], winCmd('  needs zn-gate installed for your user first. Later: zn hooks install codex'));
  const cc = lines.indexOf('Claude Code:');
  assert.equal(lines[cc + 1], '  do this yourself: in Claude Code, type /plugin marketplace add ' + MARKET + ' and then /plugin install zn-gate@usezn');
});
