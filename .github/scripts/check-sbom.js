#!/usr/bin/env node
// Checks a CycloneDX SBOM written during the release build: it must be a
// CycloneDX 1.6 JSON document with a urn:uuid serial number that names zn-gate at
// the version being released, and its components must be well formed (objects, no
// duplicates) and carry licences the project accepts.
//
// Licence policy: the SPDX ids in .github/license-allowlist.txt, the same list the npm
// and PyPI licence checks read. Expressions follow license-check.mjs: AND binds tighter
// than OR, an OR is allowed when one branch is, an AND only when every part is, and a
// "<base> WITH <exception>" pair is allowed only as one of the pairs deny.toml documents
// (today only "Apache-2.0 WITH LLVM-exception"), with its base on the allowlist.
//
// Usage: node check-sbom.js <sbom.cdx.json> <version>
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const [file, version] = process.argv.slice(2);
if (!file || !version) {
  console.error('usage: check-sbom.js <sbom.cdx.json> <version>');
  process.exit(2);
}

const ALLOWLIST = path.join(__dirname, '..', 'license-allowlist.txt');
// "<base> WITH <exception>" pairs accepted, only on the base deny.toml documents (same pairs as license-check.mjs).
const EXCEPTIONS = new Set(['Apache-2.0 WITH LLVM-exception']);
const EXCEPTION_IDS = new Set([...EXCEPTIONS].map((p) => p.split(' WITH ')[1]));
const OPERATORS = new Set(['(', ')', 'AND', 'OR', 'WITH']);

let allowed;
try {
  allowed = new Set(
    fs.readFileSync(ALLOWLIST, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#')),
  );
} catch (err) {
  console.error(`::error::cannot read the licence allowlist ${ALLOWLIST}: ${err.message}`);
  process.exit(1);
}

let bom;
try {
  bom = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (err) {
  console.error(`::error::${file} is not readable JSON: ${err.message}`);
  process.exit(1);
}

// Thrown for an expression the grammar cannot read.
class ParseError extends Error {}

// True when the SPDX expression is allowed; throws ParseError when it cannot be read.
function evaluate(expr) {
  const tokens = expr.match(/\(|\)|[^\s()]+/g) ?? [];
  let pos = 0;
  const atom = () => {
    const tok = tokens[pos];
    if (tok === undefined || tok === ')' || tok === 'AND' || tok === 'OR' || tok === 'WITH') throw new ParseError(expr);
    pos += 1;
    if (tok === '(') {
      const value = orExpr();
      if (tokens[pos] !== ')') throw new ParseError(expr);
      pos += 1;
      return value;
    }
    if (tokens[pos] === 'WITH') {
      const exception = tokens[pos + 1];
      if (exception === undefined || OPERATORS.has(exception)) throw new ParseError(expr);
      pos += 2;
      return allowed.has(tok) && EXCEPTIONS.has(`${tok} WITH ${exception}`);
    }
    return allowed.has(tok);
  };
  const andExpr = () => {
    let value = atom();
    while (tokens[pos] === 'AND') {
      pos += 1;
      const next = atom();
      value = value && next;
    }
    return value;
  };
  const orExpr = () => {
    let value = andExpr();
    while (tokens[pos] === 'OR') {
      pos += 1;
      const next = andExpr();
      value = value || next;
    }
    return value;
  };
  const value = orExpr();
  if (pos !== tokens.length) throw new ParseError(expr);
  return value;
}

// The "<base> WITH <exception>" pairs in an expression that are not documented pairs.
function pairsNotAllowed(expr) {
  const tokens = expr.match(/\(|\)|[^\s()]+/g) ?? [];
  const out = [];
  for (let i = 1; i + 1 < tokens.length; i += 1) {
    if (tokens[i] === 'WITH' && !EXCEPTIONS.has(`${tokens[i - 1]} WITH ${tokens[i + 1]}`)) out.push(`${tokens[i - 1]} WITH ${tokens[i + 1]}`);
  }
  return out;
}

// The ids in an expression that the allowlist does not hold (exceptions and operators excluded).
function idsNotAllowed(expr) {
  return (expr.match(/\(|\)|[^\s()]+/g) ?? []).filter((t) => !OPERATORS.has(t) && !EXCEPTION_IDS.has(t) && !allowed.has(t));
}

// Returns a problem message for one licences entry, or null when it is allowed.
function licenceEntryProblem(entry) {
  let expr;
  // CycloneDX allows either an expression or a license object in one entry, never both: refuse an entry
  // that carries both, so a permitted expression cannot hide a licence id that is not allowed.
  if (entry && typeof entry === 'object' && 'expression' in entry && 'license' in entry) {
    return 'licence entry has both an expression and a license object; use one of them';
  }
  if (entry && typeof entry === 'object' && typeof entry.expression === 'string') expr = entry.expression;
  else if (entry && typeof entry === 'object' && entry.license && typeof entry.license === 'object' && typeof entry.license.id === 'string') expr = entry.license.id;
  else return 'licence entry has no SPDX id or expression';
  let ok;
  try {
    ok = evaluate(expr);
  } catch (err) {
    if (err instanceof ParseError) return `licence "${expr}" is not a readable SPDX expression`;
    throw err;
  }
  if (ok) return null;
  const bad = idsNotAllowed(expr);
  const pairs = pairsNotAllowed(expr);
  const reasons = [];
  if (bad.length > 0) reasons.push(`not on the allowlist: ${[...new Set(bad)].join(', ')}`);
  if (pairs.length > 0) reasons.push(`unsupported base and exception pair: ${[...new Set(pairs)].join(', ')}`);
  const why = reasons.length > 0 ? reasons.join('; ') : 'no branch of it is on the allowlist';
  return `licence "${expr}" is not allowed (${why})`;
}

function componentLabel(c, i) {
  return typeof c.name === 'string' && typeof c.version === 'string' ? `components[${i}] ${c.name}@${c.version}` : `components[${i}]`;
}

function describeType(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'an array';
  return `a ${typeof v}`;
}

const main = bom.metadata && bom.metadata.component;
const problems = [];
if (bom.bomFormat !== 'CycloneDX') problems.push('bomFormat is not CycloneDX');
if (bom.specVersion !== '1.6') problems.push(`specVersion is ${bom.specVersion}, not 1.6`);
// GitHub artifact attestations reject a CycloneDX document without a serial number.
if (typeof bom.serialNumber !== 'string' || !/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(bom.serialNumber)) {
  problems.push('serialNumber is missing or is not a urn:uuid');
}
if (!main) problems.push('metadata.component is missing');
else {
  if (main.name !== 'zn-gate') problems.push(`describes ${main.name}, not zn-gate`);
  if (main.version !== version) problems.push(`describes version ${main.version}, not ${version}`);
}
// A package with no dependencies (the Python one) has no component list at all.
if (bom.components !== undefined && !Array.isArray(bom.components)) problems.push('components is not a list');

if (Array.isArray(bom.components)) {
  const seen = { nameVersion: new Map(), bomRef: new Map(), purl: new Map() };
  bom.components.forEach((c, i) => {
    if (c === null || typeof c !== 'object' || Array.isArray(c)) {
      problems.push(`components[${i}] is not an object (it is ${describeType(c)})`);
      return;
    }
    const label = componentLabel(c, i);

    const keys = [];
    if (typeof c.name === 'string' && typeof c.version === 'string') keys.push(['nameVersion', `${c.name}@${c.version}`, 'the same name and version']);
    if (typeof c['bom-ref'] === 'string') keys.push(['bomRef', c['bom-ref'], 'the same bom-ref']);
    if (typeof c.purl === 'string') keys.push(['purl', c.purl, 'the same purl']);
    for (const [table, key, what] of keys) {
      if (seen[table].has(key)) {
        problems.push(`${label} duplicates components[${seen[table].get(key)}] (${what})`);
        return;
      }
    }
    for (const [table, key] of keys) seen[table].set(key, i);

    if (!Array.isArray(c.licenses) || c.licenses.length === 0) {
      problems.push(`${label}: no licence field`);
      return;
    }
    for (const entry of c.licenses) {
      const why = licenceEntryProblem(entry);
      if (why) problems.push(`${label}: ${why}`);
    }
  });
}

if (problems.length > 0) {
  for (const p of problems) console.error(`::error::${file}: ${p}`);
  process.exit(1);
}
console.log(`${file.split('/').pop()}: zn-gate ${version}, ${(bom.components || []).length} dependencies`);
