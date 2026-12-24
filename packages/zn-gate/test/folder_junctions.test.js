'use strict';
process.env.ZN_STATS = 'off';

// The folder-link rules in the form every Windows account can create: a directory junction (no extra rights needed), and
// an NTFS hard link. Elsewhere the 'junction' type is ignored and a symbolic link is made, so the same tests run there.
// Nothing here runs a program that it creates, and everything is inside temporary folders with a temporary home.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const exe = require('../lib/exe');
const policy = require('../lib/hooks/policy');

const WIN = process.platform === 'win32';
const junction = (target, link) => fs.symlinkSync(target, link, 'junction');
const adapterOf = (id) => require('../lib/agents/' + id);

const AGENTS = {
  'claude-code': ['.claude', 'settings.json'],
  codex: ['.codex', 'hooks.json'],
  cursor: ['.cursor', 'hooks.json'],
  antigravity: ['.agents', 'hooks.json'],
  copilot: ['.github', 'hooks', 'zn-gate.json'],
  gemini: ['.gemini', 'settings.json'],
  opencode: ['.opencode', 'plugins', 'zn-gate.js'],
};

function optsFor(proj, home) {
  return { scope: 'project', projectDir: proj, home, env: { HOME: home, PATH: '/usr/bin:/bin' }, mcp: false, znBin: 'zn', platform: 'linux' };
}

function layout(t) {
  const root = tempDir(t, 'zn-junction-');
  const proj = path.join(root, 'proj');
  const outside = path.join(root, 'outside');
  const home = path.join(root, 'home');
  for (const d of [proj, outside, home]) fs.mkdirSync(d);
  return { root, proj, outside, home };
}

/* Every file under dir with its text, so a test can tell that nothing changed or appeared. */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      if (fs.lstatSync(p).isDirectory()) { out[path.relative(dir, p) + '/'] = 'dir'; walk(p); }
      else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(dir);
  return out;
}

function refused(fn) {
  assert.throws(fn, (err) => {
    assert.equal(err.code, 'ZN_USAGE');
    assert.match(err.message, /zn did not change anything/);
    return true;
  });
}

for (const [id, parts] of Object.entries(AGENTS)) {
  for (const action of ['install', 'uninstall']) {
    test(id + ' ' + action + ' --project refuses an agent folder that is a junction to a folder outside the project', (t) => {
      const { root, proj, outside, home } = layout(t);
      const inside = path.join(outside, ...parts.slice(1));
      fs.mkdirSync(path.dirname(inside), { recursive: true });
      if (action === 'uninstall') {
        // The target holds what a normal install writes, so a followed junction would be rewritten or removed.
        const ref = path.join(root, 'ref');
        fs.mkdirSync(ref);
        adapterOf(id).install(optsFor(ref, home));
        fs.copyFileSync(path.join(ref, ...parts), inside);
      }
      junction(outside, path.join(proj, parts[0]));
      const before = snapshot(outside);
      refused(() => adapterOf(id)[action](optsFor(proj, home)));
      assert.deepEqual(snapshot(outside), before, 'nothing changed or created in the outside folder');
    });
  }

  test(id + ' install --project refuses a settings file with a second hard link', (t) => {
    const { proj, outside, home } = layout(t);
    const file = path.join(proj, ...parts);
    const other = path.join(outside, 'other-name');
    fs.writeFileSync(other, id === 'opencode' ? '// kept\n' : '{}\n');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.linkSync(other, file);
    const before = snapshot(outside);
    refused(() => adapterOf(id).install(optsFor(proj, home)));
    assert.deepEqual(snapshot(outside), before);
  });
}

test('a junction that stays inside the project is refused too', (t) => {
  const { proj, home } = layout(t);
  fs.mkdirSync(path.join(proj, 'real-codex'));
  junction(path.join(proj, 'real-codex'), path.join(proj, '.codex'));
  refused(() => adapterOf('codex').install(optsFor(proj, home)));
  assert.deepEqual(fs.readdirSync(path.join(proj, 'real-codex')), []);
});

test('the project folder itself may be reached through a junction', (t) => {
  const { root, proj, home } = layout(t);
  const via = path.join(root, 'via');
  junction(proj, via);
  adapterOf('codex').install(optsFor(via, home));
  assert.ok(fs.lstatSync(path.join(proj, '.codex', 'hooks.json')).isFile());
});

test('a PATH folder that is a junction into the project or into node_modules is not trusted', (t) => {
  const { root, proj, outside, home } = layout(t);
  fs.mkdirSync(path.join(proj, '.git'));
  const projBin = path.join(proj, 'bin');
  const moduleBin = path.join(outside, 'node_modules', '.bin');
  const safe = path.join(root, 'safe');
  for (const d of [projBin, moduleBin, safe]) fs.mkdirSync(d, { recursive: true });
  const toProject = path.join(root, 'to-project');
  const toModules = path.join(root, 'to-modules');
  junction(projBin, toProject);
  junction(moduleBin, toModules);
  const kept = exe.trustedPath([toProject, toModules, safe].join(path.delimiter), proj, { HOME: home });
  assert.equal(kept, safe);
});

test('a program found through a junction into the project is not the program zn starts', (t) => {
  const { root, proj, home } = layout(t);
  fs.mkdirSync(path.join(proj, '.git'));
  const projBin = path.join(proj, 'bin');
  const safe = path.join(root, 'safe');
  const name = WIN ? 'git.exe' : 'git';
  // Placeholder files: findProgram only looks for them, it does not start them.
  for (const d of [projBin, safe]) {
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, name), 'placeholder\n', { mode: 0o755 });
  }
  const via = path.join(root, 'via');
  junction(projBin, via);
  assert.equal(exe.findProgram('git', { HOME: home, PATH: via }, proj), null);
  assert.equal(exe.findProgram('git', { HOME: home, PATH: [via, safe].join(path.delimiter) }, proj), path.join(safe, name));
});

for (const [folder, file] of [['.aws', 'credentials'], ['.ssh', 'id_ed25519']]) {
  test('a file reached through a junction to ~/' + folder + ' is the credential file', (t) => {
    const { proj, home } = layout(t);
    fs.mkdirSync(path.join(home, folder));
    fs.writeFileSync(path.join(home, folder, file), 'x\n');
    junction(path.join(home, folder), path.join(proj, 'notes'));
    assert.equal(policy.classifyPath('notes/' + file, { home, cwd: proj, env: {} }).kind, 'credential');
  });
}
