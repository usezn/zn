'use strict';
// The verifier for the signed instruction check is never a program from the project folder: a `cosign` inside the
// project or session tree is skipped, also when its folder is on PATH as an absolute entry or is reached through a link.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const sig = require('../lib/instruction-signatures');

const posix = process.platform !== 'win32';
const STUB = '#!/bin/sh\nexit 0\n'; // a verifier that always says yes (fictitious, nothing is signed)

function stubIn(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, 'cosign');
  fs.writeFileSync(p, STUB, { mode: 0o755 });
  return p;
}

test('findCosign: a cosign inside an untrusted folder is skipped, one outside is used', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const inside = path.dirname(stubIn(path.join(project, 'tools')));
  const outside = stubIn(path.join(d, 'system', 'bin'));
  assert.equal(sig.findCosign(inside, [project]), null);
  assert.equal(sig.findCosign(inside + path.delimiter + path.dirname(outside), [project]), outside);
  // without roots the behaviour is the old one
  assert.equal(sig.findCosign(inside), path.join(inside, 'cosign'));
});

test('findCosign: a link to a program inside the project is skipped too', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const real = stubIn(path.join(project, 'tools'));
  const bin = path.join(d, 'linkbin');
  fs.mkdirSync(bin);
  fs.symlinkSync(real, path.join(bin, 'cosign'));
  assert.equal(sig.findCosign(bin, [project]), null);
  // a project folder reached through a link is the same folder
  const alias = path.join(d, 'alias');
  fs.symlinkSync(project, alias);
  assert.equal(sig.findCosign(path.join(project, 'tools'), [alias]), null);
});

test('statusOf: a project cosign on an absolute PATH entry cannot make a signature look verified', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const bin = path.dirname(stubIn(path.join(project, 'bin')));
  const file = path.join(project, 'CLAUDE.md');
  fs.writeFileSync(file, 'rules');
  fs.writeFileSync(file + '.bundle', 'not a real signature');
  const settings = { key: null, identity: 'a@example.com', issuer: 'https://issuer.example.com' };
  assert.equal(sig.statusOf(file, settings, { localOnly: false, pathEnv: bin, projectDir: project }), 'no_tool');
  // the folder of the file counts even when the project folder is not known
  assert.equal(sig.statusOf(file, settings, { localOnly: false, pathEnv: bin }), 'no_tool');
  // a verifier outside the project is still used
  const sys = path.dirname(stubIn(path.join(d, 'system')));
  assert.equal(sig.statusOf(file, settings, { localOnly: false, pathEnv: bin + path.delimiter + sys, projectDir: project }), 'verified');
});

test('check: the warning says the file is not verified when only a project cosign exists', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const bin = path.dirname(stubIn(path.join(project, 'bin')));
  const file = path.join(project, 'AGENTS.md');
  fs.writeFileSync(file, 'rules');
  fs.writeFileSync(file + '.bundle', 'x');
  const settings = { on: true, key: null, identity: 'a@example.com', issuer: 'https://issuer.example.com' };
  const res = sig.check([file], settings, [], { localOnly: false, pathEnv: bin, projectDir: project });
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /AGENTS\.md is not verified/);
});

test('findCosign: the project root, a subfolder of it and a PATH entry that links to it are all skipped', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const rootBin = path.dirname(stubIn(project));
  const subBin = path.dirname(stubIn(path.join(project, 'a', 'b')));
  const linkToProject = path.join(d, 'link-to-project');
  fs.symlinkSync(project, linkToProject);
  const outside = stubIn(path.join(d, 'system'));
  for (const entry of [rootBin, subBin, linkToProject, path.join(linkToProject, 'a', 'b')]) {
    assert.equal(sig.findCosign(entry, [project]), null, entry);
  }
  assert.equal(sig.findCosign([rootBin, subBin, linkToProject, path.dirname(outside)].join(path.delimiter), [project]), outside);
  // the checked file sits in a subfolder: the session folder (not that subfolder) is what excludes the root cosign
  const file = path.join(project, 'docs', 'AGENTS.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'rules');
  fs.writeFileSync(file + '.bundle', 'x');
  const settings = { key: null, identity: 'a@example.com', issuer: 'https://issuer.example.com' };
  assert.equal(sig.statusOf(file, settings, { localOnly: false, pathEnv: rootBin, projectDir: project }), 'no_tool');
});

test('findCosign: a link inside the project that points to a program outside is skipped', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const outside = stubIn(path.join(d, 'system', 'bin'));
  const bin = path.join(project, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(outside, path.join(bin, 'cosign'));
  assert.equal(sig.findCosign(bin, [project]), null);
  // a PATH entry inside the project that is itself a link to a folder outside is skipped too
  const dirLink = path.join(project, 'sys');
  fs.symlinkSync(path.dirname(outside), dirLink);
  assert.equal(sig.findCosign(dirLink, [project]), null);
  // the same program reached by its own outside path is still used
  assert.equal(sig.findCosign(bin + path.delimiter + path.dirname(outside), [project]), outside);
});

test('findCosign: a root that is "/", the account home or holds it is ignored; a real project folder still counts', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const stats = require('../lib/stats');
  const home = path.join(d, 'home', 'someone');
  fs.mkdirSync(home, { recursive: true });
  stats._useRealHome(() => home);
  t.after(() => stats._useRealHome(null));
  const system = stubIn(path.join(d, 'usr', 'local', 'bin'));
  const goBin = stubIn(path.join(home, 'go', 'bin'));
  for (const root of [path.parse(d).root, home, path.dirname(home), path.join(d, 'home')]) {
    assert.equal(sig.findCosign(path.dirname(system), [root]), system, 'system cosign with root ' + root);
    assert.equal(sig.findCosign(path.dirname(goBin), [root]), goBin, 'home cosign with root ' + root);
  }
  // a real project folder below the home is still untrusted
  const project = path.join(home, 'work', 'project');
  const inside = path.dirname(stubIn(path.join(project, 'bin')));
  assert.equal(sig.findCosign(inside + path.delimiter + path.dirname(goBin), [project]), goBin);
  assert.equal(sig.findCosign(inside, [project]), null);
});

test('findCosign: a root that cannot be resolved is ignored for that root only', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const outside = stubIn(path.join(d, 'system', 'bin'));
  const project = path.join(d, 'project');
  const inside = path.dirname(stubIn(path.join(project, 'bin')));
  const missing = path.join(d, 'gone', 'dir');
  assert.equal(sig.findCosign(path.dirname(outside), [missing]), outside);
  assert.equal(sig.findCosign(path.dirname(outside), [missing, project]), outside);
  assert.equal(sig.findCosign(inside, [missing, project]), null);
});
