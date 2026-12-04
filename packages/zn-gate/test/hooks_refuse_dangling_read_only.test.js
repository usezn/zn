'use strict';
process.env.ZN_STATS = 'off';

// `zn hooks install|uninstall <agent>` in user scope, for all eight agents:
//   - a settings file that is a link to nothing is refused (exit 64, the message names the link), so the link is not
//     replaced by a plain file;
//   - a read-only file (mode 0444) is refused (exit 1, the message names the file), and stays as it was: same bytes, same
//     mode, no backup, no permission change;
//   - uninstall says "No zn hooks found" when it removed nothing, and "Removed" when it did.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const { dispatch } = require('../lib/broker/cli');

const posix = { skip: process.platform === 'win32' ? 'POSIX links and modes' : false };
const AGENTS = ['claude-code', 'codex', 'cursor', 'antigravity', 'copilot', 'gemini', 'opencode', 'zcode'];

function run(home, args) {
  let out = '';
  let err = '';
  const io = {
    cwd: home, home, env: { HOME: home, PATH: '/usr/bin:/bin' }, human: true,
    stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
  };
  return dispatch('hooks', [...args, '--no-mcp'], io).then((code) => ({ code, out, err }));
}

/* A fresh HOME with the agent installed once: returns the home and the file the agent's hooks live in. */
async function installed(t, id) {
  const home = tempDir(t, 'zn-ro-' + id + '-');
  const r = await run(home, ['install', id]);
  assert.equal(r.code, 0, r.out + r.err);
  const m = / in (\S+)/.exec(r.out.split('\n')[0]);
  assert.ok(m, r.out);
  return { home, file: m[1] };
}

function folderState(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) out[path.relative(dir, p)] = 'link:' + fs.readlinkSync(p);
      else if (st.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = fs.readFileSync(p).toString('base64') + ':' + (st.mode & 0o777).toString(8);
    }
  };
  walk(dir);
  return out;
}

for (const id of AGENTS) {
  for (const action of ['install', 'uninstall']) {
    test(id + ' ' + action + ' refuses a settings file that is a link to nothing (exit 64)', posix, async (t) => {
      const { home, file } = await installed(t, id);
      fs.unlinkSync(file);
      const missing = path.join(home, 'dotfiles-gone', 'settings-file');
      fs.symlinkSync(missing, file);
      const before = folderState(home);
      const r = await run(home, [action, id]);
      assert.equal(r.code, 64, r.out + r.err);
      assert.ok(r.err.includes(file + ' is a link to a file that does not exist, so zn did not change anything'), r.err);
      assert.ok(fs.lstatSync(file).isSymbolicLink(), 'the link is kept');
      assert.equal(fs.readlinkSync(file), missing);
      assert.deepEqual(folderState(home), before, 'nothing written');
    });

    test(id + ' ' + action + ' refuses a read-only (0444) file and leaves it as it was (exit 1)', posix, async (t) => {
      const { home, file } = await installed(t, id);
      // A file from an earlier install that someone made read-only: install would rewrite it, uninstall would edit it.
      fs.chmodSync(file, 0o444);
      const before = folderState(home);
      const r = await run(home, [action, id]);
      assert.equal(r.code, 1, r.out + r.err);
      assert.ok(r.err.includes(file + ' is read-only, so zn did not change anything'), r.err);
      assert.deepEqual(folderState(home), before, 'same bytes, same mode, no backup, nothing else written');
      assert.equal(fs.statSync(file).mode & 0o777, 0o444, 'zn never changes permissions');
    });
  }

  test(id + ' uninstall says what happened: Removed, then No zn hooks found', async (t) => {
    const { home, file } = await installed(t, id);
    const first = await run(home, ['uninstall', id]);
    assert.equal(first.code, 0, first.out + first.err);
    assert.match(first.out, new RegExp('^Removed zn hooks for ' + id + ' in '));
    const second = await run(home, ['uninstall', id]);
    assert.equal(second.code, 0, second.out + second.err);
    assert.match(second.out, new RegExp('^No zn hooks found for ' + id + ' in '));
    assert.doesNotMatch(second.out, /Removed zn hooks/);
    assert.ok(file);
  });

  test(id + ' uninstall with no config at all says No zn hooks found', async (t) => {
    const home = tempDir(t, 'zn-ro-none-' + id + '-');
    const r = await run(home, ['uninstall', id]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, new RegExp('^No zn hooks found for ' + id + ' in '));
  });

  test(id + ' uninstall leaves a read-only file with no zn hooks alone and says so', posix, async (t) => {
    const { home, file } = await installed(t, id);
    await run(home, ['uninstall', id]);
    if (!fs.existsSync(file)) return; // the agent's file was zn's alone and is gone
    fs.chmodSync(file, 0o444);
    const before = folderState(home);
    const r = await run(home, ['uninstall', id]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^No zn hooks found/);
    assert.deepEqual(folderState(home), before);
  });
}

test('opencode uninstall says No zn hooks found for a plugin file that is not zn\'s, and keeps it', async (t) => {
  const { home, file } = await installed(t, 'opencode');
  fs.writeFileSync(file, '// my own plugin\n');
  const r = await run(home, ['uninstall', 'opencode']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^No zn hooks found for opencode in /);
  assert.equal(fs.readFileSync(file, 'utf8'), '// my own plugin\n');
});

test('claude-code project install refuses a read-only .mcp.json with an old bare zn server before writing anything (exit 1)', posix, async (t) => {
  const home = tempDir(t, 'zn-ro-mcp-home-');
  const proj = tempDir(t, 'zn-ro-mcp-proj-');
  const mcp = path.join(proj, '.mcp.json');
  fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { secrets: { command: 'zn', args: ['secrets-mcp', '--agent', 'claude-code'] } } }, null, 2));
  fs.chmodSync(mcp, 0o444);
  const before = folderState(proj);
  let out = '';
  let err = '';
  const io = {
    cwd: proj, home, env: { HOME: home, PATH: '/usr/bin:/bin' }, human: true,
    stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
  };
  const code = await dispatch('hooks', ['install', 'claude-code', '--project'], io);
  assert.equal(code, 1, out + err);
  assert.ok(err.includes(mcp + ' is read-only, so zn did not change anything'), err);
  assert.deepEqual(folderState(proj), before, 'settings file not written, no backup, .mcp.json untouched');
  assert.ok(!fs.existsSync(path.join(proj, '.claude')), 'no settings folder created');
  assert.equal(fs.statSync(mcp).mode & 0o777, 0o444, 'zn never changes permissions');
});

test('claude-code project install leaves an existing settings file byte-identical when .mcp.json is read-only', posix, async (t) => {
  const home = tempDir(t, 'zn-ro-mcp2-home-');
  const proj = tempDir(t, 'zn-ro-mcp2-proj-');
  fs.mkdirSync(path.join(proj, '.claude'));
  const settings = path.join(proj, '.claude', 'settings.json');
  const original = '{\n  "model": "keep-me"\n}\n';
  fs.writeFileSync(settings, original);
  const mcp = path.join(proj, '.mcp.json');
  fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { secrets: { command: 'zn', args: ['secrets-mcp'] } } }));
  fs.chmodSync(mcp, 0o444);
  let err = '';
  const io = {
    cwd: proj, home, env: { HOME: home, PATH: '/usr/bin:/bin' }, human: true,
    stdout: { write: () => {} }, stderr: { write: (s) => { err += s; } },
  };
  const code = await dispatch('hooks', ['install', 'claude-code', '--project'], io);
  assert.equal(code, 1, err);
  assert.equal(fs.readFileSync(settings, 'utf8'), original, 'byte-identical');
  assert.deepEqual(fs.readdirSync(path.join(proj, '.claude')), ['settings.json'], 'no backup');
});
