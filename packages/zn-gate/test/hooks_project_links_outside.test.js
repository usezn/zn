'use strict';
process.env.ZN_STATS = 'off';

// A repository controls the project settings path of each agent, so it can ship a link there: to a file elsewhere on
// the machine, a hard link, or an agent folder that is a link. `zn hooks install|uninstall <agent> --project` must
// refuse all of them before it reads, backs up or writes anything: the file outside the project stays byte for byte
// the same, and no backup copy of it lands in the project. A plain project file still installs and uninstalls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const { dispatch } = require('../lib/broker/cli');

const skip = { skip: process.platform === 'win32' ? 'POSIX links (Windows links need extra rights)' : false };

const AGENTS = {
  'claude-code': { file: (p) => path.join(p, '.claude', 'settings.json') },
  codex: { file: (p) => path.join(p, '.codex', 'hooks.json') },
  cursor: { file: (p) => path.join(p, '.cursor', 'hooks.json') },
  antigravity: { file: (p) => path.join(p, '.agents', 'hooks.json') },
  copilot: { file: (p) => path.join(p, '.github', 'hooks', 'zn-gate.json') },
  gemini: { file: (p) => path.join(p, '.gemini', 'settings.json') },
  opencode: { file: (p) => path.join(p, '.opencode', 'plugins', 'zn-gate.js') },
};

const adapterOf = (id) => require('../lib/agents/' + id);

function optsFor(proj, home) {
  return { scope: 'project', projectDir: proj, home, env: { HOME: home, PATH: '/usr/bin:/bin' }, mcp: false, znBin: 'zn', platform: 'linux' };
}

/* What the agent file holds after a normal project install: the content a link target must hold for uninstall to act. */
function installedText(t, id) {
  const root = tempDir(t, 'zn-plink-ref-');
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj);
  adapterOf(id).install(optsFor(proj, root));
  return fs.readFileSync(AGENTS[id].file(proj), 'utf8');
}

/* Every path under dir with its bytes, so a test can tell that nothing changed or appeared. */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) out[path.relative(dir, p)] = 'link:' + fs.readlinkSync(p);
      else if (st.isDirectory()) { out[path.relative(dir, p) + '/'] = 'dir'; walk(p); }
      else out[path.relative(dir, p)] = fs.readFileSync(p).toString('base64');
    }
  };
  walk(dir);
  return out;
}

function layout(t) {
  const root = tempDir(t, 'zn-plink-');
  const proj = path.join(root, 'proj');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(proj);
  fs.mkdirSync(outside);
  return { root, proj, outside };
}

function refused(fn) {
  assert.throws(fn, (err) => {
    assert.equal(err.code, 'ZN_USAGE');
    assert.match(err.message, /zn did not change anything/);
    return true;
  });
}

for (const id of Object.keys(AGENTS)) {
  for (const action of ['install', 'uninstall']) {
    test(id + ' ' + action + ' --project refuses a settings file that is a link to a file outside the project', skip, (t) => {
      const { proj, outside } = layout(t);
      const target = path.join(outside, 'settings-file');
      // For uninstall the target holds zn's hooks, so a followed link would be rewritten (or deleted).
      fs.writeFileSync(target, action === 'uninstall' ? installedText(t, id) : (id === 'opencode' ? '' : '{\n    "keep": "this"\n}\n'));
      if (id === 'opencode' && action === 'install') fs.unlinkSync(target); // OpenCode's plugin: a link to a missing file
      const file = AGENTS[id].file(proj);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.symlinkSync(target, file);
      const before = snapshot(path.dirname(target));
      const projBefore = snapshot(proj);
      refused(() => adapterOf(id)[action](optsFor(proj, path.dirname(proj))));
      assert.deepEqual(snapshot(path.dirname(target)), before, 'the outside file is unchanged');
      assert.deepEqual(snapshot(proj), projBefore, 'nothing written in the project (no backup, the link kept)');
    });

    test(id + ' ' + action + ' --project refuses an agent folder that is a link to a folder outside the project', skip, (t) => {
      const { proj, outside } = layout(t);
      const file = AGENTS[id].file(proj);
      // The first folder under the project (.codex, .github, .opencode...) is the link.
      const top = path.join(proj, path.relative(proj, file).split(path.sep)[0]);
      const inside = path.join(outside, path.relative(top, file));
      fs.mkdirSync(path.dirname(inside), { recursive: true });
      if (action === 'uninstall') fs.writeFileSync(inside, installedText(t, id));
      fs.symlinkSync(outside, top);
      const before = snapshot(outside);
      refused(() => adapterOf(id)[action](optsFor(proj, path.dirname(proj))));
      assert.deepEqual(snapshot(outside), before, 'nothing changed or created in the outside folder');
    });
  }

  test(id + ' install --project refuses a settings file with a second hard link', skip, (t) => {
    const { proj, outside } = layout(t);
    const file = AGENTS[id].file(proj);
    const other = path.join(outside, 'other-name');
    fs.writeFileSync(other, id === 'opencode' ? installedText(t, id) : '{}\n');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.linkSync(other, file);
    const before = snapshot(outside);
    const projBefore = snapshot(proj);
    refused(() => adapterOf(id).install(optsFor(proj, path.dirname(proj))));
    assert.deepEqual(snapshot(outside), before);
    assert.deepEqual(snapshot(proj), projBefore);
  });

  test(id + ' install and uninstall --project still work on a plain file in the project', (t) => {
    const { proj } = layout(t);
    const file = AGENTS[id].file(proj);
    const o = optsFor(proj, path.dirname(proj));
    adapterOf(id).install(o);
    assert.ok(fs.lstatSync(file).isFile());
    const rep = adapterOf(id).uninstall(o);
    assert.equal(rep.removed, 1);
  });
}

test('a link inside the project that stays inside it is still refused (any linked folder on the path)', skip, (t) => {
  const { proj } = layout(t);
  fs.mkdirSync(path.join(proj, 'real-codex'));
  fs.symlinkSync(path.join(proj, 'real-codex'), path.join(proj, '.codex'));
  refused(() => adapterOf('codex').install(optsFor(proj, path.dirname(proj))));
  assert.deepEqual(fs.readdirSync(path.join(proj, 'real-codex')), []);
});

test('the project folder itself may be reached through a link', skip, (t) => {
  const { root, proj } = layout(t);
  const via = path.join(root, 'via');
  fs.symlinkSync(proj, via);
  adapterOf('codex').install(optsFor(via, root));
  assert.ok(fs.lstatSync(path.join(proj, '.codex', 'hooks.json')).isFile());
});

test('zn hooks install codex --project with a linked hooks file exits 64 and names the file', skip, async (t) => {
  const { root, proj, outside } = layout(t);
  const target = path.join(outside, 'hooks.json');
  fs.writeFileSync(target, '{"keep": 1}\n');
  fs.mkdirSync(path.join(proj, '.codex'));
  fs.symlinkSync(target, path.join(proj, '.codex', 'hooks.json'));
  let out = '';
  let err = '';
  const io = {
    cwd: proj, home: root, env: { HOME: root, PATH: '/usr/bin:/bin' }, human: true,
    stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
  };
  for (const action of ['install', 'uninstall']) {
    err = '';
    assert.equal(await dispatch('hooks', [action, 'codex', '--project'], io), 64, out + err);
    assert.match(err, /\.codex[\\/]hooks\.json is a symbolic link, so zn did not change anything/);
    assert.match(err, new RegExp('hooks ' + action + ' codex --project'));
  }
  assert.equal(fs.readFileSync(target, 'utf8'), '{"keep": 1}\n');
  assert.deepEqual(fs.readdirSync(path.join(proj, '.codex')), ['hooks.json']);
});

test('claude-code uninstall --project refuses a linked .mcp.json that holds zn\'s server, before the settings change', skip, (t) => {
  const { root, proj, outside } = layout(t);
  const o = optsFor(proj, root);
  adapterOf('claude-code').install(o);
  const settingsBefore = fs.readFileSync(path.join(proj, '.claude', 'settings.json'), 'utf8');
  const target = path.join(outside, 'mcp.json');
  const text = JSON.stringify({ mcpServers: { secrets: { command: 'zn', args: ['secrets-mcp', '--agent', 'claude-code'] } } }, null, 2) + '\n';
  fs.writeFileSync(target, text);
  fs.symlinkSync(target, path.join(proj, '.mcp.json'));
  // The server is zn's (`zn secrets-mcp`), so uninstall would remove it from the linked file.
  refused(() => adapterOf('claude-code').uninstall({ ...o, mcp: true }));
  assert.equal(fs.readFileSync(path.join(proj, '.claude', 'settings.json'), 'utf8'), settingsBefore);
  assert.equal(fs.readFileSync(target, 'utf8'), text);
  assert.ok(fs.lstatSync(path.join(proj, '.mcp.json')).isSymbolicLink());
});
