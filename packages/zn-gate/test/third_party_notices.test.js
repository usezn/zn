'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const notices = fs.readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8');

// Rows of the Package | Version | License | Source table.
function tableRows(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 4 || cells[0] === 'Package' || /^-+$/.test(cells[0])) continue;
    rows.push({ name: cells[0], version: cells[1], license: cells[2], source: cells[3] });
  }
  return rows;
}

test('notices table has the expected columns', () => {
  assert.match(notices, /^\| Package \| Version \| License \| Source \|$/m);
  assert.ok(tableRows(notices).length > 0);
});

test('every bundled dependency is listed with the version pinned in package.json', () => {
  const bundled = pkg.bundleDependencies || [];
  assert.ok(bundled.length > 0, 'package.json bundles at least one dependency');
  const rows = tableRows(notices);
  for (const name of bundled) {
    const pinned = (pkg.dependencies || {})[name];
    assert.ok(pinned, name + ' is bundled but not in dependencies');
    assert.match(pinned, /^\d+\.\d+\.\d+/, name + ' must be pinned to an exact version');
    const versions = rows.filter((r) => r.name === name).map((r) => r.version);
    assert.ok(versions.length > 0, name + ' is missing from THIRD_PARTY_NOTICES.md');
    assert.ok(versions.includes(pinned), name + ' pinned at ' + pinned + ' but notices list ' + versions.join(', '));
  }
});

test('the files list of package.json includes the notices file', () => {
  assert.ok(Array.isArray(pkg.files));
  assert.ok(pkg.files.includes('THIRD_PARTY_NOTICES.md'));
  assert.ok(fs.existsSync(path.join(root, 'THIRD_PARTY_NOTICES.md')));
});

// Walk the runtime closure of package.json dependencies through the lockfile
// (Node resolution: nested node_modules first, then parents) and require every
// resolved name@version to appear in the notices table.
test('every runtime dependency in package-lock.json is listed in the notices', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const pk = lock.packages;
  const seen = new Map();
  function resolve(from, name) {
    let base = from;
    for (;;) {
      const key = (base ? base + '/' : '') + 'node_modules/' + name;
      if (pk[key]) return key;
      if (!base) return null;
      const i = base.lastIndexOf('/node_modules/');
      base = i === -1 ? '' : base.slice(0, i);
    }
  }
  function walk(from, deps) {
    for (const name of Object.keys(deps || {})) {
      const key = resolve(from, name);
      assert.ok(key, name + ' is not resolvable in package-lock.json');
      if (seen.has(key)) continue;
      seen.set(key, name + '@' + pk[key].version);
      walk(key, pk[key].dependencies);
    }
  }
  walk('', pkg.dependencies);
  assert.ok(seen.size > 0);
  const listed = new Set(tableRows(notices).map((r) => r.name + '@' + r.version));
  for (const id of seen.values()) {
    assert.ok(listed.has(id), id + ' is a runtime dependency but is missing from THIRD_PARTY_NOTICES.md');
  }
});
