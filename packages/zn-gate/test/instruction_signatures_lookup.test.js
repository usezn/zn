'use strict';
// The verifier for the signed instruction check is never a program from the project folder: a `cosign` inside the
// project or session tree is skipped, also when its folder is on PATH as an absolute entry or is reached through a link.
// These rules apply on top of the trusted-location rule (system folders on PATH, or the configured path): the lookups
// below name their temporary PATH folders as trusted and stub the writable check, so only the folder rules decide.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const sig = require('../lib/instruction-signatures');

const posix = process.platform !== 'win32';
const STUB = '#!/bin/sh\nexit 0\n'; // a verifier that always says yes (fictitious, nothing is signed)
const notWritable = () => null; // temporary folders are ours: treat them as system folders in these lookups

function stubIn(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, 'cosign');
  fs.writeFileSync(p, STUB, { mode: 0o755 });
  return p;
}

/** Every folder of `pathEnv` counts as a trusted system folder; only the untrusted roots decide. */
function look(pathEnv, roots) {
  return sig.findCosign(pathEnv, { untrustedRoots: roots, trustedDirs: String(pathEnv).split(path.delimiter), writableBy: notWritable });
}

/** The same deps for statusOf / check. */
function deps(pathEnv, extra) {
  return { localOnly: false, pathEnv, trustedDirs: String(pathEnv).split(path.delimiter), writableBy: notWritable, ...extra };
}

const real = (p) => fs.realpathSync(p);

test('findCosign: a cosign inside an untrusted folder is skipped, one outside is used', { skip: !posix && 'POSIX only: cosign lookup uses POSIX PATH entries and symbolic links' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const inside = path.dirname(stubIn(path.join(project, 'tools')));
  const outside = stubIn(path.join(d, 'system', 'bin'));
  assert.equal(look(inside, [project]), null);
  assert.equal(look(inside + path.delimiter + path.dirname(outside), [project]), real(outside));
  // without roots only the trusted-location rule applies
  assert.equal(look(inside), real(path.join(inside, 'cosign')));
});

test('findCosign: a link to a program inside the project is skipped too', { skip: !posix && 'POSIX only: cosign lookup uses POSIX PATH entries and symbolic links' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const target = stubIn(path.join(project, 'tools'));
  const bin = path.join(d, 'linkbin');
  fs.mkdirSync(bin);
  fs.symlinkSync(target, path.join(bin, 'cosign'));
  assert.equal(look(bin, [project]), null);
  // a project folder reached through a link is the same folder
  const alias = path.join(d, 'alias');
  fs.symlinkSync(project, alias);
  assert.equal(look(path.join(project, 'tools'), [alias]), null);
});

test('statusOf: a project cosign on an absolute PATH entry cannot make a signature look verified', { skip: !posix && 'POSIX only: cosign lookup uses POSIX PATH entries and symbolic links' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const bin = path.dirname(stubIn(path.join(project, 'bin')));
  const file = path.join(project, 'CLAUDE.md');
  fs.writeFileSync(file, 'rules');
  fs.writeFileSync(file + '.bundle', 'not a real signature');
  const settings = { key: null, identity: 'a@example.com', issuer: 'https://issuer.example.com' };
  assert.equal(sig.statusOf(file, settings, deps(bin, { projectDir: project })), 'no_tool');
  // the folder of the file counts even when the project folder is not known
  assert.equal(sig.statusOf(file, settings, deps(bin)), 'no_tool');
  // a verifier outside the project is still used
  const sys = path.dirname(stubIn(path.join(d, 'system')));
  assert.equal(sig.statusOf(file, settings, deps(bin + path.delimiter + sys, { projectDir: project })), 'verified');
});

test('check: the warning says the file is not verified when only a project cosign exists', { skip: !posix && 'POSIX only: cosign lookup uses POSIX PATH entries and symbolic links' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const bin = path.dirname(stubIn(path.join(project, 'bin')));
  const file = path.join(project, 'AGENTS.md');
  fs.writeFileSync(file, 'rules');
  fs.writeFileSync(file + '.bundle', 'x');
  const settings = { on: true, key: null, identity: 'a@example.com', issuer: 'https://issuer.example.com' };
  const res = sig.check([file], settings, [], deps(bin, { projectDir: project }));
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /AGENTS\.md is not verified/);
});

test('findCosign: the project root, a subfolder of it and a PATH entry that links to it are all skipped', { skip: !posix && 'POSIX only: cosign lookup uses POSIX PATH entries and symbolic links' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const rootBin = path.dirname(stubIn(project));
  const subBin = path.dirname(stubIn(path.join(project, 'a', 'b')));
  const linkToProject = path.join(d, 'link-to-project');
  fs.symlinkSync(project, linkToProject);
  const outside = stubIn(path.join(d, 'system'));
  for (const entry of [rootBin, subBin, linkToProject, path.join(linkToProject, 'a', 'b')]) {
    assert.equal(look(entry, [project]), null, entry);
  }
  assert.equal(look([rootBin, subBin, linkToProject, path.dirname(outside)].join(path.delimiter), [project]), real(outside));
  // the checked file sits in a subfolder: the session folder (not that subfolder) is what excludes the root cosign
  const file = path.join(project, 'docs', 'AGENTS.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'rules');
  fs.writeFileSync(file + '.bundle', 'x');
  const settings = { key: null, identity: 'a@example.com', issuer: 'https://issuer.example.com' };
  assert.equal(sig.statusOf(file, settings, deps(rootBin, { projectDir: project })), 'no_tool');
});

test('findCosign: a link inside the project that points to a program outside is skipped', { skip: !posix && 'POSIX only: cosign lookup uses POSIX PATH entries and symbolic links' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const project = path.join(d, 'project');
  const outside = stubIn(path.join(d, 'system', 'bin'));
  const bin = path.join(project, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(outside, path.join(bin, 'cosign'));
  assert.equal(look(bin, [project]), null);
  // a PATH entry inside the project that is itself a link to a folder outside is skipped too
  const dirLink = path.join(project, 'sys');
  fs.symlinkSync(path.dirname(outside), dirLink);
  assert.equal(look(dirLink, [project]), null);
  // the same program reached by its own outside path is still used
  assert.equal(look(bin + path.delimiter + path.dirname(outside), [project]), real(outside));
  // a configured path that is a link inside the project is refused as well
  assert.equal(sig.findCosign('', { configured: path.join(bin, 'cosign'), untrustedRoots: [project] }), null);
});

test('findCosign: a root that is "/", the account home or holds it is ignored; a real project folder still counts', { skip: !posix && 'POSIX only: cosign lookup uses POSIX PATH entries and symbolic links' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const stats = require('../lib/stats');
  const home = path.join(d, 'home', 'someone');
  fs.mkdirSync(home, { recursive: true });
  stats._useRealHome(() => home);
  t.after(() => stats._useRealHome(null));
  const system = stubIn(path.join(d, 'usr', 'local', 'bin'));
  const goBin = stubIn(path.join(home, 'go', 'bin'));
  for (const root of [path.parse(d).root, home, path.dirname(home), path.join(d, 'home')]) {
    assert.equal(look(path.dirname(system), [root]), real(system), 'system cosign with root ' + root);
    // a cosign in a user folder is used only through the configured path; a broad root does not exclude it
    assert.equal(sig.findCosign('', { configured: goBin, untrustedRoots: [root] }), real(goBin), 'configured home cosign with root ' + root);
  }
  // a real project folder below the home is still untrusted
  const project = path.join(home, 'work', 'project');
  const inside = path.dirname(stubIn(path.join(project, 'bin')));
  assert.equal(look(inside + path.delimiter + path.dirname(system), [project]), real(system));
  assert.equal(look(inside, [project]), null);
  assert.equal(sig.findCosign('', { configured: goBin, untrustedRoots: [project] }), real(goBin));
  assert.equal(sig.findCosign('', { configured: path.join(inside, 'cosign'), untrustedRoots: [project] }), null);
});

test('findCosign: a cosign in a user folder such as ~/go/bin is not found on PATH; only the configured path runs it', { skip: !posix && 'POSIX only: cosign lookup uses POSIX PATH entries and symbolic links' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const goBin = stubIn(path.join(d, 'home', 'someone', 'go', 'bin'));
  // the default trusted list holds system folders only
  assert.equal(sig.findCosign(path.dirname(goBin)), null);
  // named as a trusted folder, the real writable check still refuses a folder this account can change
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    assert.equal(sig.findCosign(path.dirname(goBin), { trustedDirs: [path.dirname(goBin)] }), null);
  }
  // the configured path is the way to use it, and PATH is not searched then
  assert.equal(sig.findCosign(path.dirname(goBin), { configured: goBin }), real(goBin));
  const other = stubIn(path.join(d, 'system', 'bin'));
  assert.equal(sig.findCosign(path.dirname(other), { configured: goBin, trustedDirs: [path.dirname(other)], writableBy: notWritable }), real(goBin));
  // a configured path that is missing gives no verifier (no fallback to PATH)
  assert.equal(sig.findCosign(path.dirname(other), { configured: path.join(d, 'missing', 'cosign'), trustedDirs: [path.dirname(other)], writableBy: notWritable }), null);
  // statusOf takes it from the settings
  const file = path.join(d, 'work', 'CLAUDE.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'rules');
  fs.writeFileSync(file + '.bundle', 'x');
  const settings = { key: null, identity: 'a@example.com', issuer: 'https://issuer.example.com' };
  assert.equal(sig.statusOf(file, settings, { localOnly: false, pathEnv: path.dirname(goBin) }), 'no_tool');
  assert.equal(sig.statusOf(file, { ...settings, cosign: goBin }, { localOnly: false, pathEnv: '' }), 'verified');
});

test('findCosign: a root that cannot be resolved is ignored for that root only', { skip: !posix && 'POSIX only: cosign lookup uses POSIX PATH entries and symbolic links' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const outside = stubIn(path.join(d, 'system', 'bin'));
  const project = path.join(d, 'project');
  const inside = path.dirname(stubIn(path.join(project, 'bin')));
  const missing = path.join(d, 'gone', 'dir');
  assert.equal(look(path.dirname(outside), [missing]), real(outside));
  assert.equal(look(path.dirname(outside), [missing, project]), real(outside));
  assert.equal(look(inside, [missing, project]), null);
});
