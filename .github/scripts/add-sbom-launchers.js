#!/usr/bin/env node
// Adds the prebuilt static hook launchers to the CycloneDX SBOM of the npm package.
// cyclonedx-npm lists the JavaScript dependencies only, so the two launcher binaries
// that ship in lib/native, and the Rust standard library and musl libc they are linked
// with, would be missing from the SBOM. This adds each launcher found in the native
// folder (type "file", with its SHA-256) plus the two statically linked libraries.
//
// Usage: node add-sbom-launchers.js <sbom.cdx.json> <native-dir> [rust-version]
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PLATFORMS = ['linux-x64', 'linux-arm64'];
const LAUNCHER = 'zn-hook-launcher';

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// Returns the bom with the launcher, Rust std and musl components appended. Throws when
// no launcher is found, so a release never writes an SBOM that silently omits them.
function addLaunchers(bom, nativeDir, rustVersion) {
  const main = bom.metadata && bom.metadata.component;
  if (!main || !main.version) throw new Error('metadata.component name and version are needed');
  const licenses = main.licenses && main.licenses.length > 0 ? main.licenses : [{ license: { id: 'MIT' } }];
  const found = PLATFORMS.filter((p) => fs.existsSync(path.join(nativeDir, p, LAUNCHER)));
  if (found.length === 0) throw new Error(`no ${LAUNCHER} found under ${nativeDir}`);
  const added = found.map((p) => ({
    type: 'application',
    'bom-ref': `${LAUNCHER}-${p}@${main.version}`,
    name: `${LAUNCHER}-${p}`,
    version: main.version,
    description: `Prebuilt static hook launcher binary for ${p.replace('-', ' ')} (lib/native/${p}/${LAUNCHER})`,
    licenses,
    hashes: [{ alg: 'SHA-256', content: sha256File(path.join(nativeDir, p, LAUNCHER)) }],
    properties: [
      { name: 'zn:file-path', value: `lib/native/${p}/${LAUNCHER}` },
      { name: 'zn:platform', value: p },
    ],
  }));
  const std = { type: 'library', 'bom-ref': 'rust-std', name: 'rust-std', description: 'Rust standard library, statically linked into the launcher binaries', licenses: [{ expression: 'MIT OR Apache-2.0' }] };
  if (rustVersion) std.version = rustVersion;
  const musl = { type: 'library', 'bom-ref': 'musl-libc', name: 'musl', description: 'musl C library, statically linked into the launcher binaries', licenses: [{ license: { id: 'MIT' } }] };
  return { ...bom, components: [...(bom.components || []), ...added, std, musl] };
}

function main() {
  const [file, nativeDir, rustVersion] = process.argv.slice(2);
  if (!file || !nativeDir) {
    console.error('usage: add-sbom-launchers.js <sbom.cdx.json> <native-dir> [rust-version]');
    process.exit(2);
  }
  const text = fs.readFileSync(file, 'utf8');
  let out;
  try {
    out = addLaunchers(JSON.parse(text), nativeDir, rustVersion);
  } catch (err) {
    console.error(`::error::${file}: ${err.message}`);
    process.exit(1);
  }
  const indent = (text.match(/^\{\r?\n([ \t]+)"/) || [null, '  '])[1];
  const eol = text.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(file, JSON.stringify(out, null, indent) + eol);
  console.log(`${path.basename(file)}: launcher components added`);
}

if (require.main === module) main();

module.exports = { addLaunchers };
