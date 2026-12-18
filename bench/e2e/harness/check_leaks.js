#!/usr/bin/env node
'use strict';
/**
 * Leak check for an end-to-end run: looks for every fake secret value, and
 * its base64, base64url, hex and url-encoded forms, in the files given.
 *
 *   node check_leaks.js --values values.json --label sent <file|dir> ... [--label local <file|dir> ...]
 *
 * Prints one line per label with the count of files and findings, and the
 * value names found (never the values). Exit 1 if any "sent" file leaks, and also
 * if the provider log (the "sent" group) is missing, empty or truncated: a leak check
 * over nothing is not a pass.
 */

const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
let values = [];
const groups = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--values') values = JSON.parse(fs.readFileSync(argv[++i], 'utf8'));
  else if (argv[i] === '--label') groups.push({ label: argv[++i], paths: [] });
  else if (groups.length) groups[groups.length - 1].paths.push(argv[i]);
}

function forms(v) {
  const b = Buffer.from(v, 'utf8');
  return [v, b.toString('base64').replace(/=+$/, ''), b.toString('base64url'), b.toString('hex'), b.toString('hex').toUpperCase(), encodeURIComponent(v)]
    .filter((x, i, a) => x.length >= 8 && a.indexOf(x) === i);
}

function files(p) {
  if (!fs.existsSync(p)) return [];
  const st = fs.statSync(p);
  if (st.isFile()) return [p];
  return fs.readdirSync(p).flatMap((n) => files(path.join(p, n)));
}

// The provider log must exist, be non-empty and, when it is JSON lines, be complete.
function sentProblems(g, list) {
  const out = [];
  if (!g.paths.length) out.push('no provider log given');
  for (const p of g.paths) if (!fs.existsSync(p)) out.push('provider log missing: ' + path.basename(p));
  if (g.paths.length && !list.length && !out.length) out.push('provider log has no files');
  for (const f of list) {
    const text = fs.readFileSync(f, 'utf8');
    if (!text.trim()) { out.push('provider log empty: ' + path.basename(f)); continue; }
    if (/\.jsonl$/.test(f)) {
      const bad = !text.endsWith('\n') || text.trim().split('\n').some((l) => { try { JSON.parse(l); return false; } catch (_) { return true; } });
      if (bad) out.push('provider log truncated or not JSON lines: ' + path.basename(f));
    }
  }
  return out;
}

let sentLeaks = 0;
let sentProblemCount = 0;
const report = [];
for (const g of groups) {
  const list = g.paths.flatMap(files);
  const found = [];
  for (const f of list) {
    const text = fs.readFileSync(f, 'latin1');
    for (const v of values) {
      for (const form of forms(v.value)) {
        if (text.includes(form)) found.push({ file: path.basename(f), name: v.name, form: form === v.value ? 'raw' : 'encoded' });
      }
    }
  }
  if (g.label === 'sent') sentLeaks += found.length;
  const problems = g.label === 'sent' ? sentProblems(g, list) : [];
  sentProblemCount += problems.length;
  report.push({ label: g.label, files: list.length, findings: found.length, details: found, problems });
  console.log(g.label + ': ' + list.length + ' file(s), ' + found.length + ' finding(s)' + (found.length ? ' -> ' + found.map((x) => x.name + '(' + x.form + ') in ' + x.file).join(', ') : ''));
  for (const p of problems) console.log('ERROR ' + g.label + ': ' + p + ' (a leak check over nothing is not a pass)');
}
if (!groups.some((g) => g.label === 'sent')) { console.log('ERROR no "sent" group given: nothing was checked'); sentProblemCount++; }
if (process.env.LEAK_JSON) fs.writeFileSync(process.env.LEAK_JSON, JSON.stringify(report, null, 2) + '\n');
process.exitCode = sentLeaks || sentProblemCount ? 1 : 0;
