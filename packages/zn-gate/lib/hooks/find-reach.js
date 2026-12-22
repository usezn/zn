'use strict';

/*
 * Works out whether a `find` command can reach the files zn keeps in its own folder (~/.zn: the vault, the settings and the
 * audit log), and with which action. Nothing is run and the disk is not read: the expression is evaluated on the names of
 * those files. A test zn cannot work out (a date, an owner, a variable) counts as "may be true", so it never hides a file.
 */

// Relative to the zn folder. `d`: a folder.
const ENTRIES = [
  ['', 'd'], ['vault', 'd'], ['vault/secrets.age', 'f'], ['vault/identity.age', 'f'], ['vault/keychain.json', 'f'],
  ['audit.jsonl', 'f'], ['evidence.jsonl', 'f'], ['config.json', 'f'], ['org-policy.json', 'f'], ['auto-allow.json', 'f'],
  ['hook-launcher.json', 'f'], ['stats.json', 'f'], ['requests.jsonl', 'f'], ['team.json', 'f'], ['team-upload.json', 'f'], ['team-upload.lock', 'f'],
  ['audit.jsonl.lock', 'f'], ['evidence.jsonl.lock', 'f'], ['unlock-failures', 'f'], ['state', 'd'], ['state/instruction-signatures.json', 'f'],
  ['state/zcode-hooks-enabled.json', 'f'], ['canary.json', 'f'], ['team-notice.json', 'f'], ['mcp-pins', 'd'], ['run', 'd'], ['keys', 'd'], ['hooks', 'd'],
];
// What opens the vault: not read through a find that points at it.
const KEY_FILE_RE = /\.age$|^vault\/keychain\.json$/;

const FIND_PROGRAM_RE = /^(?:g?find|bfs)(?:\.exe)?$/i;
const ONE_ARG = new Set(['-amin', '-anewer', '-atime', '-cmin', '-cnewer', '-context', '-ctime', '-fstype', '-gid', '-group', '-ilname', '-inum',
  '-links', '-lname', '-mmin', '-mtime', '-newer', '-perm', '-samefile', '-uid', '-used', '-user', '-xtype', '-regextype', '-mindepth', '-flags',
  '-Bmin', '-Bnewer', '-Btime', '-files0-from']);
const OUTPUT_ARGS = { '-print': 0, '-print0': 0, '-ls': 0, '-printf': 1, '-fprint': 1, '-fprint0': 1, '-fls': 1, '-fprintf': 2 };
const ALWAYS = new Set(['-depth', '-d', '-daystart', '-follow', '-ignore_readdir_race', '-noignore_readdir_race', '-noleaf', '-mount', '-xdev', '-x', '-warn',
  '-nowarn', '-true']);
const EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const NAME_TESTS = { '-name': [0, 0], '-iname': [0, 1], '-path': [1, 0], '-wholename': [1, 0], '-ipath': [1, 1], '-iwholename': [1, 1] };

// Words in front of the program a command runs, with their options that take a value in the next word.
const WRAPPERS = new Map(Object.entries({
  sudo: 'ughpCTUDR', doas: 'uC', env: 'uC', command: '', nohup: '', nice: 'n', ionice: 'cnp', time: 'fo', timeout: 'ks', busybox: '', toybox: '', stdbuf: 'ioe', setsid: '',
  exec: 'a', xargs: 'adEILnPs', parallel: 'jaINn', do: '', then: '', else: '', if: '', elif: '', while: '', until: '', '!': '', '{': '',
}));
const CHANGERS = new Set(['rm', 'unlink', 'shred', 'srm', 'wipe', 'rmdir', 'truncate', 'mv', 'dd', 'tee', 'trash', 'trash-put', 'gio', 'del', 'erase', 'remove-item', 'chmod',
  'chown', 'chattr', 'ln', 'install']);
const LISTERS = new Set(['ls', 'stat', 'file', 'du', 'wc', 'echo', 'printf', 'basename', 'dirname', 'realpath', 'readlink', 'test', '[', '[[', 'true', 'cksum', 'md5sum', 'sha1sum',
  'sha256sum', 'sha512sum', 'shasum', 'b2sum']);
const READERS = new Set(['cat', 'grep', 'egrep', 'fgrep', 'rg', 'head', 'tail', 'less', 'more', 'sed', 'jq', 'diff', 'cmp', 'sort', 'uniq', 'cut', 'strings', 'xxd', 'od', 'hexdump',
  'tr', 'nl', 'column', 'comm', 'tac', 'rev', 'paste', 'fold']);
// Programs that change a folder itself and not what it holds, unless they are told to go into it.
const ONE_AT_A_TIME = new Set(['rm', 'unlink', 'rmdir', 'truncate', 'chmod', 'chown', 'chattr', 'touch', 'tee', 'dd']);
const SED_READS_RE = /^(?:(?:\d+|\$)?(?:,(?:\d+|\$))?[pdq]|s([^\w\s\\])(?:(?!\1)[^\n])*\1(?:(?!\1)[^\n])*\1[gpiI\d]*)$/;

const PATTERN_MAX = 4096;
const NEST_MAX = 200;
const REGEX_BRACKETS_MAX = 200;
// Steps (expression nodes, pattern characters, names compared) spent on the finds of one command. An ordinary find takes a
// few hundred; past the cap the command is refused, because starting points x tests x files can grow without end.
const WORK_MAX = 2000000;
const NO = 0; const MAYBE = 1; const YES = 2;

class TooMuchWork extends Error {}
const newWork = (max = WORK_MAX) => ({
  left: max,
  use(n) { this.left -= n; if (this.left < 0) throw new TooMuchWork('find'); },
});
const FREE = { use() {} };

const baseName = (w) => String(w || '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');

/** Where the program of a command stands, after sudo, xargs and the like and their options. */
function programAt(words) {
  let values = '';
  let k = 0;
  for (; k < words.length; k++) {
    const w = words[k];
    if (/^-./.test(w)) {
      if (/^-[A-Za-z]+$/.test(w) && values.includes(w[w.length - 1])) k++;
      continue;
    }
    if (/^[A-Za-z_]\w*=/.test(w) || /^\d+[smhd]?$/.test(w)) continue;
    const name = baseName(w);
    if (!WRAPPERS.has(name)) break;
    values = WRAPPERS.get(name);
  }
  return k;
}

/** Whether a program that normally only reads writes a file with these arguments. */
function writesWith(name, rest) {
  const has = (re) => rest.some((x) => re.test(x));
  if (name === 'sort') return has(/^-[a-zA-Z]*o|^--(?:o|comp)/);
  if (name === 'uniq' || name === 'xxd') return rest.filter((x) => !/^-|^\d+$/.test(x)).length > 1;
  if (name === 'rg') return has(/^--(?:pre|hostname-bin)(?:=|$)/);
  if (name === 'less') return has(/^-[a-zA-Z]*[oO]|^--(?:log|LOG)|^\+/);
  if (name === 'file') return has(/^-[a-zA-Z]*C|^--compile/);
  if (name === 'sed') {
    if (has(/^-[a-zA-Z]*[if]|^--(?:in|fi)/)) return true;
    const e = rest.findIndex((x) => /^(?:-[a-zA-Z]*e|--expression)$/.test(x));
    const script = e >= 0 ? rest[e + 1] : rest.find((x) => !x.startsWith('-'));
    return !SED_READS_RE.test(script || '') || rest.filter((x) => /^(?:-[a-zA-Z]*e|--expression)/.test(x)).length > 1;
  }
  return false;
}

/** What a command does with the files it is given: 'change', 'read', 'list', or 'other' (zn does not know the program). */
function commandKind(words) {
  const k = programAt(words);
  const name = baseName(words[k]);
  const rest = words.slice(k + 1);
  if (!name) return words.some((w) => baseName(w) === 'xargs') ? 'list' : 'other'; // xargs alone prints
  if (words.slice(0, k).some((w) => /^(?:-S|--split-string)/.test(w))) return 'other';
  if (CHANGERS.has(name)) return 'change';
  if (LISTERS.has(name)) return writesWith(name, rest) ? 'change' : 'list';
  if (READERS.has(name)) return writesWith(name, rest) ? 'change' : 'read';
  return 'other';
}

/** Whether a command given a folder can also take what the folder holds (rm -r, mv, an unknown program). */
function takesFolders(words) {
  const k = programAt(words);
  return !ONE_AT_A_TIME.has(baseName(words[k])) || words.slice(k + 1).some((x) => /^-[a-zA-Z]*[rR]|^--rec/.test(x));
}

/** One character set of a glob at `i` ([abc], [!a-z]): { end, has } or null when it is not closed. */
function charSet(p, i) {
  let j = i + 1;
  const not = p[j] === '!' || p[j] === '^';
  if (not) j++;
  const from = j;
  const parts = [];
  let exact = true;
  while (j < p.length && (p[j] !== ']' || j === from)) {
    if (p[j] === '[' && /[:.=]/.test(p[j + 1] || '')) {
      const close = p.indexOf(p[j + 1] + ']', j + 2);
      if (close < 0) return null;
      exact = false;
      j = close + 2;
      continue;
    }
    if (p[j] === '\\' && j + 1 < p.length) j++;
    const a = p[j];
    if (p[j + 1] === '-' && j + 2 < p.length && p[j + 2] !== ']') { parts.push([a, p[j + 2]]); j += 3; } else { parts.push([a, a]); j++; }
  }
  if (j >= p.length) return null;
  return { end: j, exact, has: (c) => !exact || parts.some(([a, b]) => c >= a && c <= b) !== not };
}

/** A find glob, read once: { toks, exact }, or null when zn cannot tell what it matches. */
function compileGlob(pattern, fold, work = FREE) {
  work.use(Math.min(pattern.length, PATTERN_MAX) + 1);
  if (pattern.length > PATTERN_MAX || /[$`]/.test(pattern)) return null;
  const p = fold ? pattern.toLowerCase() : pattern;
  const toks = [];
  let exact = true;
  for (let i = 0; i < p.length; i++) {
    if (p[i] === '*') { if (toks[toks.length - 1] !== '*') toks.push('*'); continue; }
    if (p[i] === '?') { toks.push(() => true); continue; }
    const set = p[i] === '[' ? charSet(p, i) : null;
    if (set) { toks.push(set.has); if (!set.exact) exact = false; i = set.end; continue; }
    if (p[i] === '\\' && i + 1 < p.length) i++;
    const c = p[i];
    toks.push((x) => x === c);
  }
  return { toks, exact };
}

/** Whether a compiled glob matches `text` (a * also takes a slash and a leading dot). */
function runGlob(glob, text, fold, work = FREE) {
  if (!glob) return MAYBE;
  const { toks, exact } = glob;
  const s = fold ? text.toLowerCase() : text;
  work.use(fold ? s.length + 1 : 1);
  let t = 0; let n = 0; let star = -1; let mark = 0; let steps = 0;
  while (n < s.length) {
    if (++steps === 256) { work.use(steps); steps = 0; }
    if (t < toks.length && toks[t] === '*') { star = t++; mark = n; } else if (t < toks.length && toks[t](s[n])) { t++; n++; } else if (star >= 0) { t = star + 1; n = ++mark; } else { work.use(steps); return NO; }
  }
  work.use(steps);
  while (toks[t] === '*') t++;
  if (t < toks.length) return NO;
  return exact ? YES : MAYBE;
}

const globMatch = (pattern, text, fold, work = FREE) => runGlob(compileGlob(pattern, fold, work), text, fold, work);

/**
 * The plain text a -regex needs in a path, read once: a list of groups, each a list of alternatives, each a list of pieces.
 * null when zn cannot tell. The pattern is never run (it comes from the command and could take very long).
 */
function compileRegex(pattern, work = FREE) {
  work.use(Math.min(pattern.length, PATTERN_MAX) + 1);
  if (pattern.length > PATTERN_MAX || /[$`]/.test(pattern.replace(/\$$/, ''))) return null;
  if ((pattern.match(/[{(]/g) || []).length > REGEX_BRACKETS_MAX) return null;
  // After a backslash: a sign that stands for itself, or an operator (\w \W \s \b \< \1 ...), which is not text the path needs.
  const read = pattern.toLowerCase().replace(/\\([\s\S])/g, (m, c) => {
    if (c === '.') return '\u0001';
    if (/[-_/]/.test(c)) return c;
    return /[\w\\<>'`]/.test(c) ? '\u0002' : m;
  });
  // A set may hold a ] as its first character: []a], [^]a].
  const last = read.lastIndexOf(']') + 1;
  const plain = read.slice(0, last).replace(/\[\^?\]?[^\]]*\]/g, '\u0002') + read.slice(last);
  // A character with a quantifier after it, and all of a group (it may be optional), are not needed text.
  const need = (piece) => piece.replace(/[\s\S](?:\\?[?*+]|\\?\{[^}]*\})/g, '\u0002').split(/[^\w\u0001/-]+/).map((x) => x.replace(/\u0001/g, '.')).filter(Boolean);
  if (!/\\?[()]/.test(plain)) return [plain.split(/\\?\|/).map(need)];
  const groups = [];
  const outside = plain.replace(/\\?\((?:[^()\\]|\\[^()])*\\?\)(?:\\?[?*+])?/g, '\u0002');
  if (!/[()|]/.test(outside)) groups.push([need(outside)]);
  const inner = /\\?\(((?:[^()\\]|\\[^()])*)\\?\)(?!\\?[?*{])/.exec(plain);
  if (inner && !/[()|]/.test(outside)) groups.push(inner[1].split(/\\?\|/).map(need));
  return groups;
}

/** NO only when a piece of plain text the regex needs is not in the path; anything else may match. */
function runRegex(groups, text, work = FREE) {
  if (!groups) return MAYBE;
  const s = text.toLowerCase();
  const missing = (pieces) => pieces.some((x) => { work.use(s.length + 1); return !s.includes(x); });
  return groups.some((alternatives) => alternatives.every(missing)) ? NO : MAYBE;
}

const regexMayMatch = (pattern, text) => runRegex(compileRegex(pattern), text);

class Unreadable extends Error {}

/** The words after `find`, as { roots, expr }. expr is a tree of { op, kids } and { test, arg } nodes. */
function parseFind(words) {
  let i = 0;
  const roots = [];
  for (; i < words.length; i++) {
    const w = words[i];
    if (/^-(?:[HLPEXdsx]+|O\d*)$/.test(w)) continue;
    if (w === '-D') { i++; continue; }
    if (w === '-f') { if (words[i + 1] !== undefined) roots.push(words[++i]); continue; }
    if (w === '--') continue;
    break;
  }
  for (; i < words.length && !/^(?:-.+|[(!),])$/.test(words[i]); i++) roots.push(words[i]);
  const from = { roots, unknownRoots: false, maxdepth: Infinity, depthFirst: false, explicit: false, prunes: false, wholePath: false };
  const list = (nest) => {
    if (nest > NEST_MAX) throw new Unreadable('nested');
    const items = [];
    do { items.push(either(nest)); } while (words[i] === ',' && ++i);
    return items.length === 1 ? items[0] : { op: ',', kids: items };
  };
  const either = (nest) => {
    const kids = [all(nest)];
    while (words[i] === '-o' || words[i] === '-or') { i++; kids.push(all(nest)); }
    return kids.length === 1 ? kids[0] : { op: 'or', kids };
  };
  const all = (nest) => {
    const kids = [];
    while (i < words.length && !['-o', '-or', ',', ')'].includes(words[i])) {
      if (words[i] === '-a' || words[i] === '-and') { i++; continue; }
      let not = false;
      while (words[i] === '!' || words[i] === '-not') { not = !not; i++; }
      if (i >= words.length) break;
      const node = one(nest);
      kids.push(not ? { op: 'not', kids: [node] } : node);
    }
    return { op: 'and', kids };
  };
  const one = (nest) => {
    const w = words[i++];
    if (w === '(') {
      const inner = list(nest + 1);
      if (words[i] === ')') i++;
      return inner;
    }
    if (EXEC.has(w)) {
      const cmd = [];
      while (i < words.length && words[i] !== ';' && !(words[i] === '+' && words[i - 1] === '{}')) cmd.push(words[i++]);
      i++;
      from.explicit = true;
      return { test: 'act', arg: commandKind(cmd), folders: takesFolders(cmd) };
    }
    if (w === '-delete') { from.explicit = true; from.depthFirst = true; return { test: 'act', arg: 'delete' }; }
    if (w in OUTPUT_ARGS) { i += OUTPUT_ARGS[w]; from.explicit = true; return { test: 'act', arg: 'print' }; }
    if (w === '-depth' || w === '-d') from.depthFirst = true;
    if (w === '-maxdepth') { const n = words[i++] || ''; from.maxdepth = /^\d+$/.test(n) ? Number(n) : Infinity; return { test: 'yes' }; } // the last one counts
    if (w === '-files0-from') from.unknownRoots = true;
    if (ALWAYS.has(w)) return { test: 'yes' };
    if (w === '-false') return { test: 'no' };
    if (w === '-prune') from.prunes = true;
    if (w === '-prune' || w === '-empty') return { test: w };
    if (w === '-regex' || w === '-iregex' || (w in NAME_TESTS && NAME_TESTS[w][0])) from.wholePath = true;
    if (w in NAME_TESTS || w === '-regex' || w === '-iregex' || w === '-type' || w === '-size') return { test: w, arg: words[i++] || '' };
    if (ONE_ARG.has(w) || /^-newer[aBcm][aBcmt]$/.test(w)) i++;
    return { test: 'maybe' };
  };
  const parts = [];
  // A closing bracket with no opening one: find refuses it; zn reads on so nothing after it is left out.
  while (i < words.length) { parts.push(list(0)); if (words[i] === ')') i++; }
  from.expr = parts.length === 1 ? parts[0] : { op: ',', kids: parts };
  return from;
}

// A pattern that matches all of these says nothing about zn's files (-name '*'); one that matches the last is a kind of file.
const ANY_NAMES = ['q7', 'Makefile', 'main.c', 'package.json'];

/** Evaluates the expression on one file. `see(kind, named, own, folders)` is called for every action that may run on it. */
function evaluate(expr, file, see, work) {
  let named = false;
  let own = false;
  let pruned = false;
  const leaf = (n, sure, inNot) => {
    if (n.test === 'yes') return YES;
    if (n.test === 'no') return NO;
    if (n.test === 'act') { see(n.arg, named, own, n.folders); return n.arg === 'print' || n.arg === 'delete' ? YES : MAYBE; }
    if (n.test === '-prune') { if (sure) pruned = true; return YES; }
    if (n.test === '-empty') return file.type === 'd' ? NO : MAYBE; // zn's folders hold something; a file may be new
    if (n.test === '-size') return /^0[bcwkMG]?$/.test(n.arg) ? NO : MAYBE;
    if (n.test === '-type') return /[$`]/.test(n.arg) ? MAYBE : (n.arg.split(',').includes(file.type) ? YES : NO);
    if (n.test in NAME_TESTS) {
      const [whole, fold] = NAME_TESTS[n.test];
      if (n.glob === undefined) {
        n.glob = compileGlob(n.arg, fold, work);
        const fits = ANY_NAMES.map((x) => runGlob(n.glob, whole ? '/' + x : x, fold, work) !== NO);
        n.picky = fits.includes(false);
        n.own = !fits[fits.length - 1];
      }
      const r = runGlob(n.glob, whole ? file.shown : file.name, fold, work);
      if (r !== NO && !inNot) { named = named || n.picky; own = own || n.own; }
      return r;
    }
    if (n.test === '-regex' || n.test === '-iregex') {
      if (n.regex === undefined) n.regex = compileRegex(n.arg, work);
      const r = runRegex(n.regex, file.shown, work);
      if (r !== NO && !inNot && /[a-z]{2}|\[[^\]]*\][^[]*\[/i.test(n.arg)) named = own = true;
      return r;
    }
    return MAYBE;
  };
  const walk = (n, sure, inNot) => {
    work.use(1);
    if (n.test) return leaf(n, sure, inNot);
    if (n.op === 'not') return YES - walk(n.kids[0], sure, !inNot);
    if (n.op === ',') { let last = YES; for (const k of n.kids) last = walk(k, sure, inNot); return last; }
    const stop = n.op === 'and' ? NO : YES;
    let value = YES - stop;
    for (const k of n.kids) {
      const r = walk(k, sure && value === YES - stop, inNot);
      if (r === stop) return stop;
      if (r === MAYBE) value = MAYBE;
    }
    return value;
  };
  const value = walk(expr, true, false);
  return { value, pruned, named, own };
}

/**
 * What a find does to zn's own files. `words`: the words after `find`. `place(root)`: the absolute folders (with forward
 * slashes) a starting point may be, or null when zn cannot tell. `folders`: zn's folders, in the same form; `key`: how a
 * path is compared; `work`: the steps left for this command. Returns null when it reaches none of them, { slow } when there is
 * too much to work out, or { change, read, print, printNamed, printKey }.
 */
function reachOf(words, where) {
  try { return reach(words, where); } catch (err) {
    if (err instanceof Unreadable) return { change: true };
    if (err instanceof TooMuchWork) return { slow: true };
    throw err;
  }
}

function reach(words, { place, folders, key, work = newWork() }) {
  work.use(words.length + 1);
  const q = parseFind(words);
  const out = { change: false, read: false, print: false, printNamed: false, printKey: false };
  const starts = [];
  const seen = new Set();
  // The same folder written twice (/ / /./) is one starting point; how it is written only counts for a test on the whole path.
  const start = (abs, typed, sure) => {
    const id = JSON.stringify([abs, q.wholePath ? typed : '']);
    if (!seen.has(id)) { seen.add(id); starts.push({ abs, typed, sure }); }
  };
  for (const r of new Set(q.roots.length ? q.roots : ['.'])) {
    work.use(r.length + 50);
    const at = place(r, work);
    if (at) for (const abs of at.dirs) start(abs, at.typed, true);
    else start(null, r, false);
  }
  if (q.unknownRoots) start(null, '.', false);
  for (const folder of folders) {
    // The folders above zn's hold it: a program that takes a whole folder takes zn's files with it.
    const above = folder.split('/').slice(0, -1).map((_, n, all) => all.slice(0, n + 1).join('/') || '/');
    const files = [...above.map((full) => ({ rel: null, type: 'd', full, is: key(full), below: key(full === '/' ? full : full + '/') })), ...ENTRIES.map(([rel, type]) => { const full = rel ? folder + '/' + rel : folder; return { rel, type, full, is: key(full), below: key(full + '/') }; })];
    for (const start of starts) {
      // A starting point zn cannot tell may be the folder that holds zn's own: only a name that points at zn's files counts there.
      const abs = start.abs === null ? folder.replace(/\/[^/]*$/, '') || '/' : start.abs;
      const top = abs.endsWith('/') ? abs : abs + '/';
      const absKey = key(abs);
      const topKey = key(top);
      for (const { rel, type, full, is, below } of files) {
        work.use(5);
        const inside = is === absKey ? '' : (below.startsWith(topKey) ? full.slice(top.length) : null);
        if (inside === null) continue;
        const steps = inside ? inside.split('/') : [];
        if (steps.length > q.maxdepth) continue;
        const shownAt = (n) => (n === 0 ? start.typed : start.typed.replace(/\/$/, '') + '/' + steps.slice(0, n).join('/'));
        const fileAt = (n, t) => ({ name: n === 0 ? abs.split('/').pop() : steps[n - 1], shown: shownAt(n), type: t });
        let skipped = false;
        for (let n = 0; q.prunes && n < steps.length && !skipped && !q.depthFirst; n++) skipped = evaluate(q.expr, fileAt(n, 'd'), () => {}, work).pruned;
        if (skipped) continue;
        const see = (kind, named, own, takes) => {
          if (!start.sure && !named) return;
          if (rel === null && !start.sure) return;
          if (kind === 'print') { out.print = true; out.printNamed = out.printNamed || (named && rel !== null); out.printKey = out.printKey || (own && KEY_FILE_RE.test(rel || '')); return; }
          // -exec grep -l, -exec echo: what they print is followed like the names the find prints.
          if (kind === 'list' || kind === 'read') {
            if (kind === 'read' && own && KEY_FILE_RE.test(rel || '')) out.read = true;
            out.print = true;
            out.printKey = out.printKey || (own && KEY_FILE_RE.test(rel || ''));
            return;
          }
          // -delete leaves a folder that holds something.
          if (kind === 'delete' ? type === 'f' : (rel !== null || takes)) out.change = true;
        };
        const end = evaluate(q.expr, fileAt(steps.length, type), see, work);
        if (!q.explicit && end.value !== NO) see('print', end.named, end.own);
        if (out.change) return out;
      }
    }
  }
  return out.change || out.read || out.print ? out : null;
}

/** Whether a command runs what it is given as shell code: eval, source, or a shell with no script of its own (sh, bash -s, sh -c "$(...)"). */
function runsItsInput(words) {
  const k = words.findIndex((w) => !w.startsWith('-') && !/^[A-Za-z_]\w*=/.test(w) && !WRAPPERS.has(baseName(w)));
  if (k < 0) return false;
  const name = baseName(words[k]);
  if (name === 'eval' || name === 'source' || name === '.') return true;
  if (!/^(?:ba|da|z|k|a|fi)?sh$/.test(name)) return false;
  const rest = words.slice(k + 1).filter((w) => !/^[<>$]?\(?$/.test(w));
  return !rest.length || rest[0].startsWith('-');
}

const FLOW_NEST_MAX = 40;
const BLOCK_ENDS = new Set(['}', 'done', 'fi', 'esac']);

/** The simple commands of a shell text: a list of pipelines, each a list of { text, subs }; subs are its $( ), ` `, <( ), >( ) and ( ). */
function pipelinesOf(text) {
  let i = 0;
  const parse = (close, nest) => {
    if (nest > FLOW_NEST_MAX) throw new Unreadable('nested');
    const pipes = [];
    let cmd = { text: '', subs: [] };
    let pipe = [cmd];
    const next = () => { cmd = { text: '', subs: [] }; pipe.push(cmd); };
    const end = () => { pipes.push(pipe); cmd = { text: '', subs: [] }; pipe = [cmd]; };
    const inner = (kind, skip) => { i += skip; const from = i; const pipes = parse(kind === '`' ? '`' : ')', nest + 1); cmd.subs.push({ kind, pipes, raw: text.slice(from, i) }); cmd.text += '\u0001'; };
    let quoted = false;
    for (; i < text.length; i++) {
      const c = text[i];
      const two = c + (text[i + 1] || '');
      if (c === '\\') { cmd.text += two; i++; continue; }
      if (two === '$(' && text[i + 2] !== '(') { inner('$(', 2); continue; }
      if (c === '`') { if (close === '`') break; inner('`', 1); continue; }
      if (c === '"') { quoted = !quoted; cmd.text += c; continue; }
      if (quoted) { cmd.text += c; continue; }
      if (c === "'") { const to = text.indexOf("'", i + 1); const stop = to < 0 ? text.length : to; cmd.text += text.slice(i, stop + 1); i = stop; continue; }
      if (two === '<(' || two === '>(') { inner(two, 2); continue; }
      if (c === '(') { inner('(', 1); continue; }
      if (c === ')') { if (close === ')') break; end(); continue; }
      if (c === '#' && /(?:^|\s)$/.test(cmd.text.slice(-1))) { while (i + 1 < text.length && text[i + 1] !== '\n') i++; continue; }
      if (c === '|') { if (two === '||') { i++; end(); } else { if (two === '|&') i++; next(); } continue; }
      if (c === '&' && (text[i + 1] === '>' || /[<>]$/.test(cmd.text))) { cmd.text += c; continue; }
      if (c === ';' || c === '&' || c === '\n') { end(); continue; }
      cmd.text += c;
    }
    end();
    return pipes;
  };
  const out = [];
  for (; i < text.length; i++) out.push(...parse('', 0));
  return out;
}

const wordsOf = (text) => (text.replace(/(?:\d*|&)>>?\|?&?\s*[^\s<>|;&]+|<+/g, ' ').match(/(?:[^\s'"\\]|\\[\s\S]?|'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?)+/g) || [])
  .map((w) => w.replace(/'([^']*)'?|\\([\s\S]?)|"/g, (m, a, b) => (a !== undefined ? a : b || '')));

/**
 * For each find of a shell text, in order: `words`, those after the word find, each $( ) in one piece, and `effect`, what happens to the names it
 * prints. 'change': they reach a command that is not a
 * known reader; 'read': they are the arguments of one that prints files; null: they are only listed, filtered or counted.
 */
function printedGoesTo(text) {
  const found = [];
  const worst = (a, b) => (a === 'change' || b === 'change' ? 'change' : a || b);
  // One command that takes the names: { effect, stops }.
  const take = (cmd, how) => {
    const words = wordsOf(cmd.text);
    if (how === '(' && !words.some((w) => w !== '\u0001')) return { effect: null };
    const kind = commandKind(words);
    if (kind === 'change' || kind === 'other') return { effect: 'change' };
    const asFiles = how === '$(' || how === '`' || words.some((w) => /^(?:xargs|parallel)$/.test(baseName(w)));
    const name = baseName(words[programAt(words)]);
    const counts = !asFiles && (name === 'wc' || (/^[ef]?grep$/.test(name) && words.some((w) => /^-[a-zA-Z]*[cq]|^--(?:count|quiet)/.test(w))));
    return { effect: asFiles && kind === 'read' ? 'read' : null, stops: counts };
  };
  // `after(effect so far)`: what the names meet once they leave this list of pipelines.
  const walk = (pipes, after) => {
    const blocks = [];
    pipes.forEach((pipe, p) => { if (pipe.length > 1 && BLOCK_ENDS.has(wordsOf(pipe[0].text)[0])) blocks.push([p, pipe]); });
    // What the pipe after each block does with what it is given, worked out once, the last one first.
    let worstAfter = null;
    const blockEffect = new Map();
    for (const [n, pipe] of blocks.reverse()) {
      for (const next of pipe.slice(1)) { const t = take(next, '|'); worstAfter = worst(worstAfter, t.effect); if (t.stops) break; }
      blockEffect.set(n, worstAfter);
    }
    const closing = blocks.map(([n]) => n).reverse();
    pipes.forEach((pipe, p) => {
      pipe.forEach((cmd, c) => {
        const follow = () => {
          let effect = null;
          const go = (list, from) => {
            for (let n = from; n < list.length; n++) {
              const t = take(list[n], '|');
              effect = worst(effect, t.effect);
              if (t.stops) return true;
            }
            return false;
          };
          if (go(pipe, c + 1)) return effect;
          // { find ...; } | xargs rm: the block's own pipe takes them too.
          const n = closing.find((x) => x > p);
          if (n !== undefined) effect = worst(effect, blockEffect.get(n));
          return worst(effect, after());
        };
        const at = found.length;
        const words = /find|bfs/i.test(cmd.text) ? wordsOf(cmd.text) : [];
        const program = words.findIndex((w) => FIND_PROGRAM_RE.test(w.split(/[\\/]/).pop()));
        if (program >= 0) {
          let n = words.slice(0, program + 1).join('').split('\u0001').length - 1;
          found.push({ effect: null, words: words.slice(program + 1).map((w) => w.replace(/\u0001/g, () => { const x = cmd.subs[n++]; return x ? '$(' + x.raw + ')' : ''; })) });
          let effect = follow();
          for (const x of cmd.subs) if (x.kind === '>(') for (const q of x.pipes) for (const y of q) effect = worst(effect, take(y, '|').effect);
          found[at].effect = effect;
        }
        for (const x of cmd.subs) {
          walk(x.pipes, () => {
            if (x.kind === '>(') return null;
            const t = take(cmd, x.kind);
            return t.stops ? t.effect : worst(t.effect, follow());
          });
        }
      });
    });
  };
  try { walk(pipelinesOf(text), () => null); } catch (err) {
    if (err instanceof Unreadable) return [{ effect: 'change', words: null }];
    throw err;
  }
  return found;
}

module.exports = { FIND_PROGRAM_RE, reachOf, commandKind, runsItsInput, printedGoesTo, globMatch, regexMayMatch, newWork, _parseFind: parseFind };
