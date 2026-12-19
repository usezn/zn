'use strict';

// The plugin directory refuses any file that is not an image and holds 256 KiB or more, and the plugins bundle the
// exact bytes of the npm package (plugins/tools/build-plugin-repo.js, MAX_TEXT_BYTES), so neither the limit nor the
// file can be changed at build time. This test fails as soon as a file the package ships reaches that size, before a
// release cannot be built.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const PKG = path.join(__dirname, '..');
const MAX_TEXT_BYTES = 256 * 1024;
const IMAGE = /\.(?:png|jpe?g|gif|webp)$/i;
// Native launchers are built by the release workflow and left out of the plugins by the builder.
const NOT_BUNDLED = /^lib\/native\//;

function walk(abs, rel, out) {
  const st = fs.lstatSync(abs);
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(abs).sort()) walk(path.join(abs, name), rel + '/' + name, out);
  } else if (st.isFile()) {
    out.push({ rel, size: st.size });
  }
  return out;
}

function shippedFiles() {
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'));
  const roots = pkg.files.map((f) => f.replace(/\/$/, ''))
    .concat((pkg.bundleDependencies || []).map((d) => 'node_modules/' + d));
  const out = [];
  for (const r of roots) {
    const abs = path.join(PKG, r);
    if (fs.existsSync(abs)) walk(abs, r, out);
  }
  return out.filter((f) => !IMAGE.test(f.rel) && !NOT_BUNDLED.test(f.rel));
}

test('every file the package ships stays under the 256 KiB limit of the plugin directory', () => {
  const files = shippedFiles();
  assert.ok(files.some((f) => f.rel === 'lib/hooks/policy.js'), 'the walk found lib/hooks/policy.js');
  const over = files.filter((f) => f.size >= MAX_TEXT_BYTES).map((f) => f.rel + ' (' + f.size + ' bytes)');
  assert.deepEqual(over, [], 'these files are 256 KiB or more, so the Claude Code and ZCode plugins cannot be built ' +
    '(plugins/tools/build-plugin-repo.js refuses them, and the bundled bytes must be the npm package bytes). Split the ' +
    'file into modules (as lib/hooks/policy.js loads lib/hooks/policy-*.js) instead of raising the limit:\n  ' + over.join('\n  '));
});
