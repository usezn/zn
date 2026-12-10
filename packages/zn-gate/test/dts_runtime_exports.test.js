'use strict';
// The other direction of dts_exports.test.js: every public export of the package entry (lib/client.js) must be
// declared in lib/client.d.ts, so a TypeScript user can call what the JavaScript and the API reference offer.
// Names that start with an underscore are internal (test hooks). A new runtime export fails this test until it is
// declared, or listed in NOT_DECLARED below with the reason.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const lib = path.resolve(__dirname, '..', 'lib');

// Exports that are deliberately not in the declarations. Empty today.
const NOT_DECLARED = new Set();

function declaredNames(src) {
  const names = new Set();
  for (const m of src.matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:const|function|class|interface|type)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of src.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of m[1].split(',')) {
      const n = part.trim().split(/\s+as\s+/).pop();
      if (n) names.add(n);
    }
  }
  return names;
}

test('the name reader finds functions, constants, classes and re-exports', () => {
  const names = declaredNames([
    'export function a(): void;', 'export declare const B: number;', 'export class C {}',
    "export { d, e as f } from './x';", "export type { G } from './x';", 'export interface H {}',
  ].join('\n'));
  assert.deepStrictEqual([...names].sort(), ['B', 'C', 'G', 'H', 'a', 'd', 'f']);
});

test('every public export of lib/client.js is declared in lib/client.d.ts', () => {
  const mod = require(path.join(lib, 'client'));
  const declared = declaredNames(fs.readFileSync(path.join(lib, 'client.d.ts'), 'utf8'));
  const missing = Object.keys(mod).filter((n) => !n.startsWith('_') && !NOT_DECLARED.has(n) && !declared.has(n));
  assert.deepStrictEqual(missing, [], 'exported at runtime but missing from lib/client.d.ts: ' + missing.join(', '));
});
