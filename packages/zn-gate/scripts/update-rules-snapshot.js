#!/usr/bin/env node
'use strict';

// Writes the snapshot entry of each rule layer (test/fixtures/rules_snapshot/<layer>/<version>.json).
//
// It refuses to record a change whose layer version did not increase: that is
// exactly what the snapshot test exists to catch. --force writes anyway and
// prints a loud warning; a reviewer must justify any such change in the pull
// request (see CONTRIBUTING.md).

const path = require('path');
const { spawnSync } = require('child_process');
const {
  computeSnapshot,
  readSnapshot,
  writeSnapshot,
  compareLayer,
  BLOCKING_CODES,
  LAYERS,
  SNAPSHOT_DIR,
} = require('../test/helpers/rules_snapshot');

const argv = process.argv.slice(2);
const force = argv.includes('--force');
// --new-layer <name> (repeatable): that layer is new, so having no entry yet is not an error. An existing layer with no fixtures stays one.
const newLayers = new Set(argv.flatMap((a, i) => (a === '--new-layer' && argv[i + 1] ? [argv[i + 1]] : [])));
// --dir <folder>: another fixture folder (used by the generator's own test).
const dirAt = argv.indexOf('--dir');
const dir = dirAt >= 0 && argv[dirAt + 1] ? path.resolve(argv[dirAt + 1]) : SNAPSHOT_DIR;
// --history-dir <folder under the package>: where git history decides whether a layer is new (the generator's own test).
const histAt = argv.indexOf('--history-dir');
const historyDir = (histAt >= 0 && argv[histAt + 1]) || 'test/fixtures/rules_snapshot';
const PKG_DIR = path.join(__dirname, '..');

// A layer is new only when no commit holds fixtures for it: not HEAD, and not origin/next when that ref exists. When git cannot
// answer, the layer counts as having history (fail closed).
function layerHasHistory(name) {
  const refs = ['HEAD'];
  if (spawnSync('git', ['-C', PKG_DIR, 'rev-parse', '--verify', '-q', 'origin/next']).status === 0) refs.push('origin/next');
  for (const ref of refs) {
    const r = spawnSync('git', ['-C', PKG_DIR, 'ls-tree', '-r', '--name-only', ref, '--', `${historyDir}/${name}/`], { encoding: 'utf8' });
    if (r.status !== 0 || r.stdout.trim()) return true;
  }
  return false;
}
for (const name of newLayers) {
  if (layerHasHistory(name)) {
    console.error(`--new-layer ${name}: fixtures for this layer are already in git (or git cannot say), so it is not a new layer. Restore its fixture folder instead.`);
    process.exit(1);
  }
}
const previous = readSnapshot(dir);
const next = computeSnapshot();

if (previous) {
  const blocking = [];
  for (const name of Object.keys(LAYERS)) {
    // A layer named with --new-layer has no entry yet: its first entry is written below.
    if (newLayers.has(name) && !(previous.layers[name] || []).length) continue;
    for (const p of compareLayer(name, previous.layers[name], next.layers[name])) {
      if (BLOCKING_CODES.includes(p.code)) blocking.push(p.message);
    }
  }
  if (blocking.length && !force) {
    console.error(blocking.join('\n'));
    console.error('Nothing written. Bump the version constant(s) above so they increase, or pass --force if a reviewer has approved a change without a bump.');
    process.exit(1);
  }
  if (blocking.length && force) {
    const bar = '!'.repeat(72);
    console.error(bar);
    console.error('WARNING: --force is writing a rule change without a version increase.');
    console.error('A reviewer must justify this in the pull request:');
    for (const m of blocking) console.error('  - ' + m);
    console.error(bar);
  }
}

writeSnapshot(next, dir);
const summary = Object.entries(next.layers).map(([name, l]) => `${name} ${l.version} (${l.ids.length} ids)`).join(', ');
console.log(`wrote ${path.relative(process.cwd(), dir) || dir}`);
console.log(summary);
