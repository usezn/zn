'use strict';
// Every page under docs/ that carries a "Last reviewed: YYYY-MM-DD" line must have been reviewed in
// the last 45 days. The checker takes the current date as an argument, so the unit tests use a fixed
// clock and never break by themselves; only the run over the real docs uses today's date. That run
// fails on purpose 45 days after the last review of a page: re-read the page, fix what changed and
// update its date.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const docsDir = path.resolve(__dirname, '..', '..', '..', 'docs');
const MAX_AGE_DAYS = 45;
const DAY_MS = 24 * 60 * 60 * 1000;

function markdownFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...markdownFiles(p));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out.sort();
}

// The "Last reviewed" lines of a page, outside code fences: [{ raw, date }] where date is a Date or null.
function reviewLines(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const found = [];
  let fence = null;
  for (const line of lines) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (m) {
      if (!fence) fence = m[1];
      else if (m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1].trim()) fence = null;
      continue;
    }
    if (fence) continue;
    const r = /^\s*Last reviewed:\s*(.*?)\s*$/i.exec(line);
    if (!r) continue;
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(r[1]);
    let date = null;
    if (d) {
      const t = new Date(Date.UTC(+d[1], +d[2] - 1, +d[3]));
      if (t.getUTCFullYear() === +d[1] && t.getUTCMonth() === +d[2] - 1 && t.getUTCDate() === +d[3]) date = t;
    }
    found.push({ raw: r[1], date });
  }
  return found;
}

// Returns a list of problems for one page's text at the given date (empty when the page is fine or
// carries no "Last reviewed" line).
function reviewProblems(text, now, maxDays = MAX_AGE_DAYS) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const problems = [];
  const lines = reviewLines(text);
  if (lines.length > 1) problems.push('more than one "Last reviewed" line');
  for (const l of lines) {
    if (!l.date) {
      problems.push('"Last reviewed" is not a date written as YYYY-MM-DD: ' + l.raw);
      continue;
    }
    const age = Math.floor((today - l.date.getTime()) / DAY_MS);
    if (age > maxDays) problems.push('last reviewed ' + l.raw + ', ' + age + ' days ago (limit ' + maxDays + ')');
  }
  return problems;
}

const FIXED_NOW = new Date(Date.UTC(2026, 11, 10, 15, 30));

test('a page reviewed today or recently passes', () => {
  assert.deepEqual(reviewProblems('# T\n\nLast reviewed: 2026-12-10\n', FIXED_NOW), []);
  assert.deepEqual(reviewProblems('# T\n\nLast reviewed: 2026-11-11\n', FIXED_NOW), []);
});

test('a page reviewed exactly 45 days ago passes and 46 days ago fails', () => {
  assert.deepEqual(reviewProblems('# T\n\nLast reviewed: 2026-10-26\n', FIXED_NOW), []);
  const p = reviewProblems('# T\n\nLast reviewed: 2026-10-25\n', FIXED_NOW);
  assert.equal(p.length, 1);
  assert.match(p[0], /46 days ago/);
});

test('an old page passes again when the clock is earlier', () => {
  const text = '# T\n\nLast reviewed: 2026-09-01\n';
  assert.equal(reviewProblems(text, FIXED_NOW).length, 1);
  assert.deepEqual(reviewProblems(text, new Date(Date.UTC(2026, 9, 1))), []);
});

test('a page without a "Last reviewed" line is not checked', () => {
  assert.deepEqual(reviewProblems('# T\n\nNo date here.\n', FIXED_NOW), []);
});

test('a date in a code fence is ignored', () => {
  assert.deepEqual(reviewProblems('# T\n\n```\nLast reviewed: 2020-01-01\n```\n', FIXED_NOW), []);
});

test('a date that is not YYYY-MM-DD, or does not exist, is rejected', () => {
  assert.equal(reviewProblems('# T\n\nLast reviewed: 10 December 2026\n', FIXED_NOW).length, 1);
  assert.equal(reviewProblems('# T\n\nLast reviewed: 2026-02-31\n', FIXED_NOW).length, 1);
});

test('two "Last reviewed" lines on one page are rejected', () => {
  const text = '# T\n\nLast reviewed: 2026-12-01\n\nLast reviewed: 2026-12-02\n';
  assert.equal(reviewProblems(text, FIXED_NOW).length, 1);
});

test('the real docs with a "Last reviewed" line were reviewed in the last 45 days', () => {
  const bad = [];
  let checked = 0;
  for (const file of markdownFiles(docsDir)) {
    const text = fs.readFileSync(file, 'utf8');
    if (reviewLines(text).length === 0) continue;
    checked++;
    const rel = path.relative(docsDir, file).split(path.sep).join('/');
    for (const p of reviewProblems(text, new Date())) bad.push('docs/' + rel + ': ' + p);
  }
  assert.ok(checked >= 2, 'expected at least the install matrix and the compatibility page to carry a "Last reviewed" line');
  assert.deepEqual(bad, []);
});
