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
// differs from package.json (when that pins an exact version) or from package-lock.json.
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

if (errors.length) {
  for (const e of errors) console.error(`error: ${e}`);
  process.exit(1);
}
console.log(`bundled dependencies OK: ${bundled.join(', ')}`);
