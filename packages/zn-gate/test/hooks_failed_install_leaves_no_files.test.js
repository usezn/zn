'use strict';
process.env.ZN_STATS = 'off';

// A failed `zn hooks install <agent>` (user scope) leaves no new file behind: no backup, no launcher, no state file.
// A file that was there before the run is never removed or changed.
//   - a read-only HOME (the settings folder is writable, the launcher folder is not): Claude Code, Codex, Cursor, Gemini;
//   - a read-only agent folder (the launcher folder is writable, the settings folder is not): Antigravity, ZCode.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const { dispatch } = require('../lib/broker/cli');

const skip = process.platform === 'win32' ? 'POSIX modes' : (typeof process.getuid === 'function' && process.getuid() === 0 ? 'root ignores modes' : false);

function run(home, args) {
  let out = '';
  let err = '';
  const io = {
    cwd: home, home, env: { HOME: home, PATH: '/usr/bin:/bin' }, human: true,
    stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
  };
  return dispatch('hooks', [...args, '--no-mcp'], io).then((code) => ({ code, out, err }));
}

/* Every entry under dir (files, folders, links), with the bytes of each file. */
function tree(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      const st = fs.lstatSync(p);
      const rel = path.relative(dir, p);
      if (st.isSymbolicLink()) out[rel] = 'link:' + fs.readlinkSync(p);
      else if (st.isDirectory()) { out[rel + '/'] = 'dir'; walk(p); } else out[rel] = fs.readFileSync(p).toString('base64');
    }
  };
  walk(dir);
  return out;
}

/* Where an agent keeps its settings file, relative to HOME: learned from a successful install in a scratch HOME. */
async function settingsRel(t, id) {
  const probe = tempDir(t, 'zn-probe-' + id + '-');
  const r = await run(probe, ['install', id]);
  assert.equal(r.code, 0, r.out + r.err);
  const m = / in (\S+)/.exec(r.out.split('\n')[0]);
  assert.ok(m, r.out);
  return path.relative(fs.realpathSync(probe), fs.realpathSync(m[1]));
}

async function homeWithSettings(t, id) {
  const rel = await settingsRel(t, id);
  const home = tempDir(t, 'zn-fail-' + id + '-');
  const file = path.join(home, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ "keep": true }\n');
  return { home, file };
}

/* Runs fn with dir read-only, and makes it writable again before the scratch folder is removed. */
async function readOnly(dir, fn) {
  fs.chmodSync(dir, 0o555);
  try { return await fn(); } finally { fs.chmodSync(dir, 0o755); }
}

for (const id of ['claude-code', 'codex', 'cursor', 'gemini']) {
  test(id + ': an install that cannot write its launcher (read-only HOME) leaves no backup', { skip }, async (t) => {
    const { home, file } = await homeWithSettings(t, id);
    const before = tree(home);
    const r = await readOnly(home, () => run(home, ['install', id]));
    assert.notEqual(r.code, 0, r.out + r.err);
    assert.deepEqual(tree(home), before, 'nothing new in HOME');
    assert.equal(fs.readFileSync(file, 'utf8'), '{ "keep": true }\n');
  });
}

for (const id of ['antigravity', 'zcode']) {
  test(id + ': an install into a read-only agent folder leaves no launcher and no state file', { skip }, async (t) => {
    const { home, file } = await homeWithSettings(t, id);
    const before = tree(home);
    const r = await readOnly(path.dirname(file), () => run(home, ['install', id]));
    assert.notEqual(r.code, 0, r.out + r.err);
    assert.deepEqual(tree(home), before, 'nothing new in HOME');
    assert.equal(fs.readFileSync(file, 'utf8'), '{ "keep": true }\n');
  });
}
