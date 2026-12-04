'use strict';

// zn-gate uninstall ends with a check of what is still set up. That closing check must not write anything into the
// zn home: no decision-log entry and no session state file. An existing decision log is kept as it was. Temporary
// folders only; the home, XDG and ZN_HOME folders are all inside a temporary folder.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { dispatch } = require('../lib/broker/cli');
const { report } = require('../lib/check');
const { tempDir } = require('./helpers/tmp');

function machine(t) {
  const home = tempDir(t, 'zn-ucc-home-');
  const cwd = tempDir(t, 'zn-ucc-cwd-');
  const xdgConfig = tempDir(t, 'zn-ucc-xdgc-');
  const xdgData = tempDir(t, 'zn-ucc-xdgd-');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const zhome = path.join(home, '.zn');
  const env = {
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: xdgConfig, XDG_DATA_HOME: xdgData, ZN_HOME: zhome,
    PATH: process.env.PATH,
  };
  return { home, cwd, env, zhome };
}

function io(m, extra = {}) {
  let out = '';
  const o = {
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { out += s; } },
    stdin: { isTTY: true },
    env: m.env, home: m.home, cwd: m.cwd, human: true, claude: null, ancestry: () => null,
    envList: [],
    confirm: async () => true,
    ...extra,
  };
  return { o, out: () => out };
}

// Every file under a folder, relative to it, sorted.
function listFiles(dir, base = dir, acc = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return acc; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listFiles(p, base, acc);
    else acc.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return acc.sort();
}

async function installBoth(m) {
  const c1 = io(m);
  assert.equal(await dispatch('hooks', ['install', 'claude-code', '--no-mcp'], c1.o), 0, c1.out());
  const c2 = io(m, { cwd: m.cwd });
  assert.equal(await dispatch('hooks', ['install', 'claude-code', '--project', '--no-mcp'], c2.o), 0, c2.out());
}

test('uninstall leaves no new decision-log entry and no session state in the zn home', async (t) => {
  const m = machine(t);
  await installBoth(m);
  const before = listFiles(m.zhome);
  const c = io(m);
  assert.equal(await dispatch('uninstall', [], c.o), 0, c.out());
  const added = listFiles(m.zhome).filter((f) => !before.includes(f));
  assert.deepEqual(added, [], 'uninstall created these files in the zn home: ' + added.join(', '));
  assert.equal(fs.existsSync(path.join(m.zhome, 'evidence.jsonl')), false, 'no decision log is created by the closing check');
});

test('uninstall keeps an existing decision log exactly as it was', async (t) => {
  const m = machine(t);
  await installBoth(m);
  fs.mkdirSync(m.zhome, { recursive: true });
  const log = path.join(m.zhome, 'evidence.jsonl');
  const kept = '{"agent":"claude-code","verdict":"block"}\n';
  fs.writeFileSync(log, kept);
  const c = io(m);
  assert.equal(await dispatch('uninstall', [], c.o), 0, c.out());
  assert.equal(fs.readFileSync(log, 'utf8'), kept, 'the decision log of the user is not changed');
});

test('the closing report does not claim a test that was not run', () => {
  const out = [];
  const code = report({
    results: [{ id: 'claude-code', name: 'Claude Code', state: 'protected', checked: false, notes: [] }],
    removed: true,
    warnings: [],
  }, (s) => out.push(s));
  const text = out.join('');
  assert.equal(text.includes('blocked the .env file'), false, text);
  assert.ok(text.includes('its hook was not run here'), text);
  assert.equal(code, 0, text);
});
