'use strict';

/*
 * A command can use a path it does not spell out: the {} of find and xargs, the variable of a loop. When .. follows it, the file it
 * names depends on how deep that path is: from ~/app, {}/../../../.zn is ~/.zn for a match two folders down. Here the command is
 * written again with that path at each depth that matters, and the checks read each of those as a plain command. No disk is read.
 */

const ANY = 'x';
// More readings than this and the command is refused, not checked in part.
const MAX_READINGS = 64;
// The .. of more cd words than this are not added up: a long script has many, one after another.
const MAX_ENTERED = 8;
const ENTERS_RE = /^(?:cd|chdir|pushd|-C.*|--(?:chdir|directory|cwd|cd|wd|workdir)(?:=.*)?)$/;
const FIND_RE = /^(?:g?find|bfs)(?:\.exe)?$/i;
// Folders that name no parent of their own in the text.
const NO_PARENT_RE = /^(?:\.|\.\.|~[^/]*|\$\w+|\$\{\w+\}|)$/;

const baseOf = (word) => word.slice(word.lastIndexOf('/') + 1);
/** `word` without the slashes at its end; a word of slashes only is the root. */
function noSlash(word) {
  let end = word.length;
  while (end > 1 && word[end - 1] === '/') end--;
  return word.slice(0, end);
}

/** The words of each simple command, without quotes and backslashes. A backslash is read as a separator too, as on Windows. */
function segmentsOf(text) {
  const bare = text.replace(/["']/g, '');
  const reads = [bare.replace(/\\/g, '')];
  if (bare.includes('\\')) reads.push(bare.replace(/\\/g, '/'));
  return reads.map((t) => t.split(/[;|&()`<>\n]/).map((s) => s.split(/\s+/).filter(Boolean)));
}

/** How many folders up the .. of a command can go: those of its cd (and -C) words together, and the most that another word has. */
function upsOf(text) {
  if (!text.includes('.')) return 0;
  let most = 0;
  for (const segments of segmentsOf(text)) {
    let entered = 0;
    let enter = 0;
    let word = 0;
    for (const words of segments) {
      const enters = words.some((w) => ENTERS_RE.test(w));
      for (const w of words) {
        if (!w.includes('..')) continue;
        const n = w.split(/[/=:,{}]/).filter((x) => x === '..' || x === '-C..').length;
        if (enters) { entered += n; enter = Math.max(enter, n); } else word = Math.max(word, n);
      }
    }
    most = Math.max(most, Math.max(Math.min(entered, MAX_ENTERED), enter) + word);
  }
  return most;
}

/** `folder` and the folders below it, down to `levels`. */
function foldersDown(folder, levels, from = 0) {
  const out = [];
  for (let d = from; d <= levels; d++) out.push(d ? (folder === '/' ? '' : noSlash(folder)) + ('/' + ANY).repeat(d) : folder);
  return out;
}

/**
 * A starting point as the folder that holds it: what is under src, a or b is under the folder they are in, one level down. `self` when the text
 * names no parent (., .., ~, $DIR).
 */
function holder(word) {
  const w = noSlash(word.split('/').map((x) => (/[*?[{]/.test(x) ? ANY : x)).join('/'));
  const name = baseOf(w);
  if (w === '/' || NO_PARENT_RE.test(name)) return { folder: w || '.', self: true };
  const cut = w.lastIndexOf('/');
  return { folder: cut < 0 ? '.' : w.slice(0, cut) || '/', self: false };
}

/** Where the paths of the command can start: the starting points of its finds, and the words of its loops that are not plain names under this folder. */
function startsOf(text) {
  const starts = new Map();
  const add = (word, zero) => {
    const { folder, self } = holder(word);
    starts.set(folder, starts.get(folder) || (self && zero));
  };
  starts.set('.', false); // any other name: one level or more below this folder
  for (const words of segmentsOf(text)[0]) {
    const at = words.findIndex((w) => FIND_RE.test(baseOf(w)));
    if (at >= 0) {
      let i = at + 1;
      while (i < words.length && (/^-(?:[HLPEXdsx]+|O\d*|-)$/.test(words[i]) || words[i] === '-D')) i += words[i] === '-D' ? 2 : 1;
      const from = i;
      while (i < words.length && !/^(?:-.+|[!,])$/.test(words[i])) i++;
      // The start itself is not a match of -name x or of -mindepth 1.
      const rest = words.slice(i);
      const either = rest.some((w) => /^(?:-o|-or|,|!|-not)$/.test(w));
      const below = rest.some((w, k) => (w === '-mindepth' && /^0*[1-9]/.test(rest[k + 1] || '')) || (!either && /^-i?name$/.test(w) && !/^[.*?[]/.test(rest[k + 1] || '')));
      if (from === i) add('.', !below);
      for (const w of words.slice(from, i)) add(w, !below);
    }
    const loop = words.indexOf('in');
    if (loop >= 2 && words[loop - 2] === 'for') {
      for (const w of words.slice(loop + 1)) if (/^[/~$]|(?:^|\/)\.\.(?:\/|$)/.test(w)) add(w, true);
    }
  }
  return starts;
}

/** The places of the text that hold a path it does not spell out: [from, to] pairs, in order; null when it has more xargs marks than are read. */
function unknownsOf(text) {
  const found = [];
  const take = (re, base = 0) => {
    for (const m of text.slice(base).matchAll(re)) found.push([base + m.index, base + m.index + m[0].length]);
  };
  // {} at the end of -exec ... {} + closes the command: it stays.
  take(/\{\d{0,3}[/.]{0,2}\}(?!\s+\+(?:\s|$|[;&|)]))/g);
  take(/\$(?:\{(?!(?:HOME|PWD)\b)[A-Za-z_@*\d][^{}$`\s]{0,200}\}|(?!(?:HOME|PWD)\b)(?:[A-Za-z_]\w*|[@*\d]))/g);
  // xargs -I % rm %/..: the mark can be any text.
  let marks = 0;
  for (const m of text.matchAll(/\bxargs\b/g)) {
    const mark = /^[^;|&\n]{0,400}?\s(?:-I\s*|--replace=)(["']?)([^\s"']{1,40})\1(?=\s)/.exec(text.slice(m.index, m.index + 500));
    if (!mark || mark[2] === '{}') continue;
    if (++marks > 20) return null;
    const from = m.index + mark[0].length;
    const word = mark[2].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    take(new RegExp(/^\w+$/.test(mark[2]) ? '(?<![\\w.-])' + word + '(?![\\w.-])' : word, 'g'), from);
  }
  // $(...) and `...` with a path after them: $(dirname $f)/../.zn
  const open = [];
  let tick = -1;
  for (let i = 0; i < text.length; i++) {
    let from = -1;
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '(') { open.push(text[i - 1] === '$' ? i - 1 : -1); continue; }
    if (text[i] === ')') from = open.length ? open.pop() : -1;
    else if (text[i] === '`') { from = tick; tick = tick < 0 ? i : -1; }
    if (from >= 0 && /^["']?\//.test(text.slice(i + 1, i + 3))) found.push([from, i + 1]);
  }
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out = [];
  for (const f of found) if (!out.length || f[0] >= out[out.length - 1][1]) out.push(f);
  return out;
}

/** The command written again with its unknown paths at each depth: a list of texts, empty when it has none, or null when there are too many. */
function levelReadings(text, { home = '', cwd = '' } = {}) {
  const ups = upsOf(text);
  if (!ups) return [];
  const unknowns = unknownsOf(text);
  if (!unknowns) return null;
  if (!unknowns.length) return [];
  const plain = (folder) => folder.replace(/^~(?=\/|$)|^\$HOME\b|^\$\{HOME\}/, () => noSlash(home.replace(/\\/g, '/'))).replace(/^\$PWD\b|^\$\{PWD\}/, () => cwd.replace(/\\/g, '/'));
  const paths = new Set();
  for (const [folder, zero] of startsOf(text)) {
    for (const p of foldersDown(plain(folder), ups, zero ? 0 : 1)) paths.add(p);
    if (paths.size > MAX_READINGS) return null;
  }
  const out = new Set();
  for (const p of paths) {
    let at = 0;
    let t = '';
    for (const [from, to] of unknowns) { t += text.slice(at, from) + p; at = to; }
    out.add(t + text.slice(at));
  }
  out.delete(text);
  return [...out];
}

module.exports = { levelReadings, upsOf, foldersDown, holder, MAX_READINGS };
