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
  ['hook-launcher.json', 'f'], ['stats.json', 'f'],
];

const FIND_PROGRAM_RE = /^(?:g?find|bfs)(?:\.exe)?$/i;
const ONE_ARG = new Set(['-amin', '-anewer', '-atime', '-cmin', '-cnewer', '-context', '-ctime', '-fstype', '-gid', '-group', '-ilname', '-inum',
  '-links', '-lname', '-mmin', '-mtime', '-newer', '-perm', '-samefile', '-uid', '-used', '-user', '-xtype', '-regextype', '-mindepth', '-flags',
  '-Bmin', '-Bnewer', '-Btime', '-files0-from']);
const OUTPUT_ARGS = { '-print': 0, '-print0': 0, '-ls': 0, '-printf': 1, '-fprint': 1, '-fprint0': 1, '-fls': 1, '-fprintf': 2 };
const ALWAYS = new Set(['-depth', '-d', '-daystart', '-follow', '-ignore_readdir_race', '-noignore_readdir_race', '-noleaf', '-mount', '-xdev', '-x', '-warn',
  '-nowarn', '-true']);
const EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const NAME_TESTS = { '-name': [0, 0], '-iname': [0, 1], '-path': [1, 0], '-wholename': [1, 0], '-ipath': [1, 1], '-iwholename': [1, 1] };

const WRAPPERS = new Set(['sudo', 'doas', 'env', 'command', 'nohup', 'nice', 'ionice', 'time', 'timeout', 'busybox', 'toybox', 'stdbuf', 'setsid', 'exec', 'xargs', 'parallel', 'do', 'then']);
const CHANGERS = new Set(['rm', 'unlink', 'shred', 'srm', 'wipe', 'rmdir', 'truncate', 'mv', 'dd', 'tee', 'trash', 'trash-put', 'gio', 'del', 'erase', 'remove-item', 'chmod',
  'chown', 'chattr', 'ln', 'install']);
const LISTERS = new Set(['ls', 'stat', 'file', 'du', 'wc', 'echo', 'printf', 'basename', 'dirname', 'realpath', 'readlink', 'test', '[', 'true', 'md5sum', 'sha1sum', 'sha256sum',
  'shasum']);
const READERS = new Set(['cat', 'grep', 'egrep', 'fgrep', 'rg', 'head', 'tail', 'less', 'more', 'awk', 'sed', 'jq', 'diff', 'cmp', 'sort', 'uniq', 'cut', 'strings', 'xxd', 'od', 'hexdump']);
const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'ash', 'fish', 'pwsh', 'powershell', 'cmd', 'perl', 'python', 'python3', 'node', 'ruby']);
const CHANGER_IN_CODE_RE = /(?:^|[^\w.-])(?:rm|unlink|unlinkSync|rmSync|shred|truncate|mv|tee|dd|rmtree|remove|del|erase|Remove-Item)(?![\w-])|>/i;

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

const isKnown = (w) => [CHANGERS, LISTERS, READERS, SHELLS].some((set) => set.has(baseName(w)));

/** What a command does with the files it is given: 'change', 'read', 'list' or 'other'. */
function commandKind(words) {
  let k = 0;
  let option = false;
  for (; k < words.length; k++) {
    const w = words[k];
    if (w.startsWith('-')) option = true;
    else if (!/^[A-Za-z_]\w*=/.test(w) && !/^\d+[smhd]?$/.test(w) && !WRAPPERS.has(baseName(w))) break;
  }
  // The word may be the value of a wrapper's option (sudo -u root rm, xargs -I {} rm {}): go on to the first command known here.
  if (option && !isKnown(words[k])) {
    const next = words.findIndex((w, n) => n > k && isKnown(w));
    if (next > 0) k = next;
  }
  const name = baseName(words[k]);
  const rest = words.slice(k + 1);
  if (CHANGERS.has(name)) return 'change';
  if ((name === 'sed' || name === 'perl') && rest.some((x) => /^(?:-[a-zA-Z]*i|--in-place)/.test(x))) return 'change';
  if (SHELLS.has(name)) return rest.some((x) => CHANGER_IN_CODE_RE.test(x)) ? 'change' : 'other';
  if (LISTERS.has(name)) return 'list';
  return READERS.has(name) ? 'read' : 'other';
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
      return { test: 'act', arg: commandKind(cmd) };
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

// A pattern that also matches this name says nothing about zn's files (-name '*').
const ANY_NAME = 'q7';

/** Evaluates the expression on one file. `see(kind, named)` is called for every action that may run on it. */
function evaluate(expr, file, see, work) {
  let named = false;
  let pruned = false;
  const leaf = (n, sure, inNot) => {
    if (n.test === 'yes') return YES;
    if (n.test === 'no') return NO;
    if (n.test === 'act') { see(n.arg, named); return n.arg === 'print' || n.arg === 'delete' ? YES : MAYBE; }
    if (n.test === '-prune') { if (sure) pruned = true; return YES; }
    if (n.test === '-empty') return NO; // zn's files and folders hold something
    if (n.test === '-size') return /^0[bcwkMG]?$/.test(n.arg) ? NO : MAYBE;
    if (n.test === '-type') return /[$`]/.test(n.arg) ? MAYBE : (n.arg.split(',').includes(file.type) ? YES : NO);
    if (n.test in NAME_TESTS) {
      const [whole, fold] = NAME_TESTS[n.test];
      if (n.glob === undefined) {
        n.glob = compileGlob(n.arg, fold, work);
        n.picky = runGlob(n.glob, whole ? '/' + ANY_NAME : ANY_NAME, fold, work) === NO;
      }
      const r = runGlob(n.glob, whole ? file.shown : file.name, fold, work);
      if (r !== NO && !inNot && n.picky) named = true;
      return r;
    }
    if (n.test === '-regex' || n.test === '-iregex') {
      if (n.regex === undefined) n.regex = compileRegex(n.arg, work);
      const r = runRegex(n.regex, file.shown, work);
      if (r !== NO && !inNot && /[a-z]{2}/i.test(n.arg)) named = true;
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
  return { value, pruned, named };
}

/**
 * What a find does to zn's own files. `words`: the words after `find`. `place(root)`: the absolute folders (with forward
 * slashes) a starting point may be, or null when zn cannot tell. `folders`: zn's folders, in the same form; `key`: how a
 * path is compared; `work`: the steps left for this command. Returns null when it reaches none of them, { slow } when there is
 * too much to work out, or { change, read, print, printNamed }.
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
  const out = { change: false, read: false, print: false, printNamed: false };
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
    const files = ENTRIES.map(([rel, type]) => { const full = rel ? folder + '/' + rel : folder; return { rel, type, full, is: key(full), below: key(full + '/') }; });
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
        const see = (kind, named) => {
          if (!start.sure && !named) return;
          // -delete leaves a folder that holds something.
          if (kind === 'delete' ? type === 'f' : kind === 'change') out.change = true;
          else if (kind === 'other') { if (named) out.change = true; } else if (kind === 'read') { if (named && /\.age$/.test(rel)) out.read = true; } else if (kind === 'print') { out.print = true; if (named) out.printNamed = true; }
        };
        const end = evaluate(q.expr, fileAt(steps.length, type), see, work);
        if (!q.explicit && end.value !== NO) see('print', end.named);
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

module.exports = { FIND_PROGRAM_RE, reachOf, commandKind, runsItsInput, globMatch, regexMayMatch, newWork, _parseFind: parseFind };
