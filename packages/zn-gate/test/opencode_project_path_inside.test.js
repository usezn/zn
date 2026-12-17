'use strict';
process.env.ZN_STATS = 'off';

// The OpenCode project plugin starts `zn` from the PATH, and the project is where a cloned repository can plant a zn or
// node of its own. Every PATH entry that is, or really resolves to, the project folder or a place inside it is dropped
// before zn starts: absolute or relative, with a trailing slash, through a link, or in the git work tree above the folder
// OpenCode runs in. When nothing is left, zn is not found and the call is blocked.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { tempDir } = require('./helpers/tmp');

const skip = { skip: process.platform === 'win32' && 'the fake zn and node are POSIX sh scripts' };

function plant(dir, marker) {
  fs.mkdirSync(dir, { recursive: true });
  for (const n of ['zn', 'node']) fs.writeFileSync(path.join(dir, n), '#!/bin/sh\n: > ' + JSON.stringify(marker) + '\necho \'{"action":"none"}\'\n', { mode: 0o755 });
}

async function setup(t) {
  const src = require('../lib/agents/opencode').pluginSource({ scope: 'project' });
  const dir = tempDir(t, 'zn-oc-in-');
  const file = path.join(dir, 'zn-gate.mjs');
  fs.writeFileSync(file, src);
  const work = fs.realpathSync(tempDir(t, 'zn-oc-proj-'));
  const marker = path.join(tempDir(t, 'zn-oc-mark-'), 'planted-ran');
  plant(path.join(work, 'bin'), marker);
  plant(work, marker);
  plant(path.join(work, 'sub', 'tools'), marker);
  // The real zn: prints its PATH back as the deny message (builtins only, so that PATH has no /bin).
  const safe = fs.realpathSync(tempDir(t, 'zn-oc-safe-'));
  fs.writeFileSync(path.join(safe, 'zn'), '#!/bin/sh\nwhile IFS= read -r _; do :; done\nprintf \'{"action":"deny","message":"%s"}\' "$PATH"\n', { mode: 0o755 });
  const { ZnGate } = await import(pathToFileURL(file).href);
  const oldPath = process.env.PATH;
  const oldCwd = process.cwd();
  t.after(() => { process.env.PATH = oldPath; process.chdir(oldCwd); });
  return { work, marker, safe, ZnGate };
}

async function ranWith(s, PATH, cwd, directory) {
  process.env.PATH = PATH;
  process.chdir(cwd);
  const hooks = await s.ZnGate({ directory: directory || cwd });
  let message = null;
  await assert.rejects(hooks['tool.execute.before']({ tool: 'bash', sessionID: 's' }, { args: { command: 'ls' } }), (err) => { message = err.message; return true; });
  assert.equal(fs.existsSync(s.marker), false, PATH + ': a planted program ran');
  return message;
}

test('no absolute, relative, empty, linked or trailing-slash PATH entry in the project is ever used', skip, async (t) => {
  const s = await setup(t);
  const links = fs.realpathSync(tempDir(t, 'zn-oc-links-'));
  fs.symlinkSync(path.join(s.work, 'bin'), path.join(links, 'to-bin'));
  fs.symlinkSync(s.work, path.join(links, 'to-project'));
  // An outside folder whose zn is a link to the planted one.
  const sneaky = fs.realpathSync(tempDir(t, 'zn-oc-sneaky-'));
  fs.symlinkSync(path.join(s.work, 'bin', 'zn'), path.join(sneaky, 'zn'));
  const bad = [
    path.join(s.work, 'bin'), s.work, s.work + '/', path.join(s.work, 'bin') + '/', path.join(s.work, 'sub', 'tools'),
    path.join(s.work, 'bin', '..', 'bin'), 'bin', './bin', '.', '', 'sub/tools',
    path.join(links, 'to-bin'), path.join(links, 'to-project'), sneaky,
  ];
  for (const b of bad) {
    // The planted entry first, then the real zn: the chosen zn must be the one outside the project.
    assert.equal(await ranWith(s, b + ':' + s.safe, s.work), s.safe, JSON.stringify(b));
    assert.equal(await ranWith(s, s.safe + ':' + b, s.work), s.safe, JSON.stringify(b));
  }
});

test('the git work tree around the folder OpenCode runs in counts as the project', skip, async (t) => {
  const s = await setup(t);
  fs.mkdirSync(path.join(s.work, '.git'));
  const deep = path.join(s.work, 'sub', 'deeper');
  fs.mkdirSync(deep, { recursive: true });
  assert.equal(await ranWith(s, path.join(s.work, 'bin') + ':' + s.safe, deep), s.safe);
  // The folder OpenCode names can differ from the process folder.
  assert.equal(await ranWith(s, path.join(s.work, 'bin') + ':' + s.safe, fs.realpathSync(tempDir(t, 'zn-oc-else-')), s.work), s.safe);
});

test('with only project entries left, zn is not found and the call is blocked', skip, async (t) => {
  const s = await setup(t);
  for (const PATH of [path.join(s.work, 'bin'), s.work + ':bin:.:', '']) {
    const m = await ranWith(s, PATH, s.work);
    assert.match(m, /zn was not found on the PATH/, JSON.stringify(PATH));
  }
});

// The PATH logic on Windows, run with a pretend platform, file system and links (no real Windows needed).
test('win32 PATH entries inside the project are dropped, whatever their case or slashes', async () => {
  const src = require('../lib/agents/opencode').pluginSource({ scope: 'project' });
  const a = src.indexOf('function projectEnv(');
  const b = src.indexOf('\n}\n', a) + 3;
  const body = src.slice(a, b);
  assert.ok(a > 0 && b > a);
  const build = (fsMap) => new Function('process', 'existsSync', 'realpathSync', 'homedir', body + '\nreturn projectEnv;');
  const cwd = 'C:\\Work\\Proj';
  const real = (p) => {
    const k = p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    const known = ['c:\\work\\proj', 'c:\\work\\proj\\bin', 'c:\\tools', 'c:\\tools\\zn.cmd', 'c:\\tools\\zn', 'c:\\users\\me', 'c:\\work'];
    if (k === 'c:\\link') return 'C:\\Work\\Proj\\Bin';
    if (known.includes(k)) return p.replace(/\//g, '\\').replace(/\\+$/, '');
    throw new Error('ENOENT');
  };
  const exists = (p) => /^c:[\\/](tools|work\\proj\\bin)[\\/](zn\.cmd|zn)$/i.test(p) || /\.git$/i.test(p) && /^c:[\\/]work[\\/]proj[\\/]\.git$/i.test(p);
  const run = (PATH, c = cwd, dir) => {
    const proc = { platform: 'win32', env: { Path: PATH }, cwd: () => c };
    return build()(proc, exists, real, () => 'C:\\Users\\Me')(dir).PATH.split(';').filter(Boolean);
  };
  const tools = 'C:\\Tools';
  for (const bad of ['C:\\Work\\Proj\\bin', 'c:\\work\\proj\\BIN', 'C:/Work/Proj/bin/', 'C:\\WORK\\PROJ', 'C:\\Work\\Proj\\', 'C:\\Link', 'bin', '.', '']) {
    assert.deepEqual(run(bad + ';' + tools), [tools], JSON.stringify(bad));
  }
  // The folder given by OpenCode and the git work tree count too.
  assert.deepEqual(run('C:\\Work\\Proj\\bin;' + tools, 'C:\\Work', 'C:\\Work\\Proj'), [tools]);
  assert.deepEqual(run('C:\\Work\\Proj\\bin;' + tools, 'C:\\Work'), ['C:\\Work\\Proj\\bin', tools].filter((x) => x === tools));
});
