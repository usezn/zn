#!/usr/bin/env node
// Fails when a link in SECURITY.md that points into docs/advisories/ does not resolve. The file must exist; when
// the link has an anchor (#...), the file must have a heading with that anchor, slugged the way GitHub slugs
// headings: code marks and link syntax are dropped, the text is lowercased, punctuation is removed, spaces become
// hyphens, and a repeated heading gets -1, -2, ... after its first slug.
//
// A link counts when its target, resolved from the folder of SECURITY.md, starts with docs/advisories/. A GitHub
// blob link (https://github.com/<owner>/<repo>/blob/<ref>/docs/advisories/...) counts too; its path is checked in
// this checkout, whatever the ref. Inline links [text](target) and reference definitions [label]: target are read
// line by line outside fenced code blocks. HTML anchors (<a href="target">, <a href='target'>, <a href=target>) are
// read tag by tag, across line breaks: each attribute of the tag is read by its name, only the first href attribute
// counts, and a tag or href value that cannot be read is a problem. Character references (&#47; for a slash) are read
// before a target is judged, and one this check does not know is a problem. Other external links are not checked.
//
//   node .github/scripts/check-security-advisory-links.mjs [SECURITY.md]     default: SECURITY.md
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ADVISORY_DIR = 'docs/advisories/';
const BLOB_URL = /^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/[^/]+\/(docs\/advisories\/.+)$/;

/* The GitHub anchor of a heading text, without the repeat suffix. */
export function slugOf(text) {
  return text
    .replace(/`/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M} _-]/gu, '')
    .replace(/ /g, '-');
}

/* The anchors of a Markdown text: the heading slugs in order, with -1, -2 for repeats. */
export function anchorsOf(text) {
  const seen = new Map();
  const out = new Set();
  let fence = null;
  for (const line of String(text).replace(/^﻿/, '').split(/\r?\n/)) {
    const f = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && /^ {0,3}[`~]+\s*$/.test(line)) fence = null;
      continue;
    }
    if (fence) continue;
    const h = line.match(/^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/);
    if (!h) continue;
    const slug = slugOf(h[1]);
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    out.add(n === 0 ? slug : `${slug}-${n}`);
  }
  return out;
}

/* The inline link and reference definition targets of one line of Markdown. */
function targetsOf(line) {
  const out = [];
  for (const m of line.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) out.push(m[1]);
  const ref = line.match(/^ {0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s+.*)?$/);
  if (ref) out.push(ref[1]);
  return out;
}

// The named references of the characters a path, a fragment or a scheme is written with. The numbers are read for any character.
const NAMED = { amp: '&', sol: '/', bsol: '\\', num: '#', period: '.', colon: ':', lowbar: '_', percnt: '%', quest: '?', equals: '=', plus: '+', quot: '"', apos: "'", lt: '<', gt: '>',
  Tab: '\t', NewLine: '\n', nbsp: '\u00a0', shy: '\u00ad' };

/* The text a browser reads from an attribute value: its character references replaced, or null when one is not known. */
export function decodeReferences(value) {
  let known = true;
  const text = value.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([A-Za-z][A-Za-z0-9]*);)/g, (whole, hex, dec, name) => {
    if (name !== undefined) {
      if (Object.hasOwn(NAMED, name)) return NAMED[name];
      known = false;
      return whole;
    }
    const code = hex !== undefined ? parseInt(hex, 16) : parseInt(dec, 10);
    if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) return String.fromCodePoint(code);
    known = false;
    return whole;
  });
  return known ? text : null;
}

const ATTR_NAME = /[^\s"'<>\/=]+/y;
const BARE_VALUE = /[^\s>]+/y;

function skipSpace(text, p) {
  while (p < text.length && /\s/.test(text[p])) p++;
  return p;
}

/* Reads the HTML anchors of a text (fenced code already blanked). Returns { hrefs: [{ line, value }], problems:
   [{ line, target, reason }] }. The line is the line where the <a tag starts. Each tag is read attribute by attribute
   up to its closing >, across line breaks; a > inside a quoted value does not close it, and only the first href
   attribute counts. Linear time: the tag scan resumes after each tag, and an unclosed quote is searched for once. */
function scanHtmlHrefs(text) {
  const hrefs = [];
  const problems = [];
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const lineOf = (index) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const deadFrom = new Map(); // quote -> position from which no closing quote exists (scans only move forward)
  const closeOf = (q, from) => {
    if (deadFrom.has(q) && from >= deadFrom.get(q)) return -1;
    const end = text.indexOf(q, from);
    if (end === -1) deadFrom.set(q, from);
    return end;
  };
  const open = /<a(?=[\s\/>])/gi;
  let m;
  while ((m = open.exec(text)) !== null) {
    const start = m.index;
    const line = lineOf(start);
    const snippet = text.slice(start, start + 40).split('\n')[0];
    let p = start + 2;
    let href = null;
    let closed = false;
    let bad = null; // reason an attribute value cannot be read
    while (p < text.length) {
      p = skipSpace(text, p);
      if (p >= text.length) break;
      const c = text[p];
      if (c === '>') {
        closed = true;
        p++;
        break;
      }
      if (c === '/') {
        p++;
        continue;
      }
      ATTR_NAME.lastIndex = p;
      const nm = ATTR_NAME.exec(text);
      if (nm === null) {
        p++;
        continue;
      }
      const name = nm[0].toLowerCase();
      p = ATTR_NAME.lastIndex;
      const eq = skipSpace(text, p);
      let value = '';
      if (text[eq] === '=') {
        p = skipSpace(text, eq + 1);
        const v = text[p];
        if (v === '"' || v === "'") {
          const close = closeOf(v, p + 1);
          if (close === -1) {
            bad = name === 'href' ? 'href value cannot be read' : 'attribute value cannot be read';
            break;
          }
          value = text.slice(p + 1, close);
          p = close + 1;
        } else {
          BARE_VALUE.lastIndex = p;
          const b = BARE_VALUE.exec(text);
          if (b === null) {
            bad = name === 'href' ? 'href value cannot be read' : 'attribute value cannot be read';
            break;
          }
          value = b[0];
          p = BARE_VALUE.lastIndex;
        }
      }
      if (name === 'href' && href === null) href = value;
    }
    if (bad !== null) {
      // The value is unreadable; resume after the next > so the following tags are still checked.
      const gt = text.indexOf('>', p);
      if (gt === -1) {
        problems.push({ line, target: snippet, reason: 'tag cannot be read to its closing >' });
        break;
      }
      problems.push({ line, target: snippet, reason: bad });
      open.lastIndex = gt + 1;
      continue;
    }
    if (!closed) {
      problems.push({ line, target: snippet, reason: 'tag cannot be read to its closing >' });
      break;
    }
    if (href !== null) hrefs.push({ line, value: href });
    open.lastIndex = p;
  }
  return { hrefs, problems };
}

/* Returns { links, problems: [{ line, target, reason }] } for the advisory links in text, in line order. Relative
   targets are read from the folder of the Markdown file: read(file) gives the text of such a file, or null when it
   does not exist. */
export function checkLinks(text, { read }) {
  const problems = [];
  let links = 0;
  const lines = String(text).replace(/^﻿/, '').split(/\r?\n/);
  let fence = null;
  const inCode = lines.map((line) => {
    const f = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && /^ {0,3}[`~]+\s*$/.test(line)) fence = null;
      return true;
    }
    return fence !== null;
  });
  const visible = lines.map((line, i) => (inCode[i] ? '' : line));
  const check = (raw, line) => {
    const plain = decodeReferences(raw);
    if (plain === null) {
      problems.push({ line, target: raw, reason: 'it has a character reference this check does not know' });
      return;
    }
    // A browser drops tabs and line breaks from an address and reads a backslash as a slash.
    const address = plain.replace(/[\t\r\n]/g, '').replace(/\\/g, '/').trim();
    let target = address;
    try { target = decodeURI(address); } catch { /* keep the text as it is */ }
    const blob = target.match(BLOB_URL);
    let rel;
    if (blob) rel = blob[1];
    else if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('/') || target.startsWith('#')) return;
    else rel = path.posix.normalize(target);
    const hash = rel.indexOf('#');
    const file = hash === -1 ? rel : rel.slice(0, hash);
    const anchor = hash === -1 ? '' : rel.slice(hash + 1);
    if (!file.startsWith(ADVISORY_DIR)) return;
    links++;
    const body = read(file);
    if (body === null) {
      problems.push({ line, target: raw, reason: `no file ${file}` });
    } else if (anchor && !anchorsOf(body).has(anchor)) {
      problems.push({ line, target: raw, reason: `no heading with anchor "#${anchor}" in ${file}` });
    }
  };
  visible.forEach((line, i) => {
    for (const raw of targetsOf(line)) check(raw, i + 1);
  });
  const html = scanHtmlHrefs(visible.join('\n'));
  for (const h of html.hrefs) check(h.value, h.line);
  problems.push(...html.problems);
  problems.sort((a, b) => a.line - b.line);
  return { links, problems };
}

function main(argv) {
  const file = argv[0] || 'SECURITY.md';
  const dir = path.dirname(file);
  const read = (rel) => {
    const p = path.join(dir, rel);
    return fs.existsSync(p) && fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8') : null;
  };
  const text = fs.readFileSync(file, 'utf8');
  // An empty policy file has no links to check; passing it would hide that the file lost its content.
  if (!text.trim()) {
    console.error(`${file} is empty, so no advisory links were checked`);
    return 1;
  }
  const { links, problems } = checkLinks(text, { read });
  if (problems.length) {
    for (const p of problems) console.error(`${file}:${p.line}: link "${p.target}" is broken: ${p.reason}`);
    console.error(`\n${problems.length} broken advisory link(s) in ${file}.`);
    return 1;
  }
  console.log(`security advisory links OK: ${links} link(s) to docs/advisories/ in ${file} resolve`);
  return 0;
}

// realpath: a symlinked checkout path would otherwise skip main() and exit 0 without checking.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error('check-security-advisory-links: ' + e.message); process.exitCode = 1; }
}
