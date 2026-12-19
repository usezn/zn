#!/usr/bin/env node
'use strict';
// Checks that every bundled dependency of the zn-gate npm package is installed before it is packed.
// `npm pack` from a tree without node_modules silently leaves bundleDependencies out of the tarball, and
// that tarball still installs offline, so a release could ship without the vault crypto library.
//
// Usage: node check-bundled-deps.js <package dir>   (run after `npm ci`, before `npm pack`)
//   - package.json "prepack" runs it, so a local `npm pack` or `npm publish` fails early;
//   - the release workflow runs it too, because it packs with --ignore-scripts.
// Fails when a bundleDependencies entry has no node_modules/<name>/package.json, or its installed version
// differs from package.json (when that pins an exact version) or from package-lock.json, or when a *.map file or a
// TypeScript source (.ts, .mts, .cts, not .d.ts) is still inside a bundled package: prune-bundled-sources.js must run first.
const fs = require('fs');
const path = require('path');

const pkgDir = path.resolve(process.argv[2] || '.');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const errors = [];

let pkg;
let lock = { packages: {} };
try {
  pkg = readJson(path.join(pkgDir, 'package.json'));
} catch (e) {
  console.error(`error: cannot read package.json in ${pkgDir}: ${e.message}`);
  process.exit(1);
}
try { lock = readJson(path.join(pkgDir, 'package-lock.json')); } catch { /* the package.json check still applies */ }

const bundled = pkg.bundleDependencies || pkg.bundledDependencies || [];
if (!Array.isArray(bundled) || bundled.length === 0) errors.push('package.json has no bundleDependencies');
for (const name of Array.isArray(bundled) ? bundled : []) {
  const file = path.join(pkgDir, 'node_modules', name, 'package.json');
  let installed;
  try {
    installed = readJson(file).version;
  } catch {
    errors.push(`bundled dependency ${name} is not installed (node_modules/${name}/package.json is missing): run npm ci before npm pack`);
    continue;
  }
  const want = (pkg.dependencies || {})[name];
  if (want && /^\d+\.\d+\.\d+([-+][\w.+-]*)?$/.test(want) && want !== installed) {
    errors.push(`bundled dependency ${name} is ${installed} but package.json pins ${want}: run npm ci`);
  }
  const locked = (lock.packages || {})[`node_modules/${name}`];
  if (locked && locked.version !== installed) {
    errors.push(`bundled dependency ${name} is ${installed} but package-lock.json has ${locked.version}: run npm ci`);
  }
}

// Source maps and TypeScript sources of bundled packages are not needed at run time and must stay out of the tarball.
const isLeftover = (n) => n.endsWith('.map') || (/\.(ts|mts|cts)$/.test(n) && !/\.d\.(ts|mts|cts)$/.test(n));
function leftovers(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) { if (ent.name !== 'node_modules') leftovers(p, out); } else if (ent.isFile() && isLeftover(ent.name)) out.push(p);
  }
  return out;
}
const found = [];
for (const [key, meta] of Object.entries(lock.packages || {})) {
  if (key.startsWith('node_modules/') && !meta.dev) leftovers(path.join(pkgDir, key), found);
}
if (found.length) {
  const shown = found.slice(0, 5).map((f) => path.relative(pkgDir, f).split(path.sep).join('/')).join(', ');
  errors.push(`${found.length} source map or TypeScript source file(s) in bundled dependencies (${shown}${found.length > 5 ? ', ...' : ''}): run prune-bundled-sources.js before npm pack`);
}

if (errors.length) {
  for (const e of errors) console.error(`error: ${e}`);
  process.exit(1);
}
console.log(`bundled dependencies OK: ${bundled.join(', ')}`);
