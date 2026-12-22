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
const NO = 0; const MAYBE = 1; const YES = 2;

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

/** Whether a find glob matches `text` (a * also takes a slash and a leading dot), in time linear in each of the two. */
function globMatch(pattern, text, fold) {
  if (pattern.length > PATTERN_MAX || /[$`]/.test(pattern)) return MAYBE;
  const p = fold ? pattern.toLowerCase() : pattern;
  const s = fold ? text.toLowerCase() : text;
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
  let t = 0; let n = 0; let star = -1; let mark = 0;
  while (n < s.length) {
    if (t < toks.length && toks[t] === '*') { star = t++; mark = n; } else if (t < toks.length && toks[t](s[n])) { t++; n++; } else if (star >= 0) { t = star + 1; n = ++mark; } else return NO;
  }
  while (toks[t] === '*') t++;
  if (t < toks.length) return NO;
  return exact ? YES : MAYBE;
}

/**
 * Whether a -regex can match `text`. The pattern is never run (it comes from the command and could take very long): it is
 * ruled out only when a piece of plain text it needs is not in the path; anything else may match.
 */
function regexMayMatch(pattern, text) {
  if (pattern.length > PATTERN_MAX || /[$`]/.test(pattern.replace(/\$$/, ''))) return MAYBE;
  const s = text.toLowerCase();
  const plain = pattern.toLowerCase().replace(/\\([.\-_/])/g, (m, c) => (c === '.' ? '\u0001' : c)).replace(/\[[^\]]*\]/g, '\u0002');
  const missing = (piece) => {
    // A character with a quantifier after it, and all of a group (it may be optional), are not needed text.
    const need = piece.replace(/.(?:\\?[?*+]|\\?\{[^}]*\})/g, '\u0002').split(/[^\w\u0001/-]+/).map((x) => x.replace(/\u0001/g, '.')).filter(Boolean);
    return need.some((x) => !s.includes(x));
  };
  if (/\\?[()]/.test(plain)) {
    const outside = plain.replace(/\\?\((?:[^()\\]|\\[^()])*\\?\)(?:\\?[?*+])?/g, '\u0002');
    if (!/[()|]/.test(outside) && missing(outside)) return NO;
    const inner = /\\?\(((?:[^()\\]|\\[^()])*)\\?\)(?!\\?[?*{])/.exec(plain);
    return inner && inner[1].split(/\\?\|/).every(missing) ? NO : MAYBE;
  }
  return plain.split(/\\?\|/).every(missing) ? NO : MAYBE;
}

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
  const from = { roots, unknownRoots: false, maxdepth: Infinity, depthFirst: false, explicit: false };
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
    if (w === '-maxdepth') { const n = Number(words[i++]); if (Number.isInteger(n)) from.maxdepth = Math.min(from.maxdepth, n); return { test: 'yes' }; }
    if (w === '-files0-from') from.unknownRoots = true;
    if (ALWAYS.has(w)) return { test: 'yes' };
    if (w === '-false') return { test: 'no' };
    if (w === '-prune' || w === '-empty') return { test: w };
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
function evaluate(expr, file, see) {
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
      const r = globMatch(n.arg, whole ? file.shown : file.name, fold);
      if (r !== NO && !inNot && globMatch(n.arg, whole ? '/' + ANY_NAME : ANY_NAME, fold) === NO) named = true;
      return r;
    }
    if (n.test === '-regex' || n.test === '-iregex') {
      const r = regexMayMatch(n.arg, file.shown);
      if (r !== NO && !inNot && /[a-z]{2}/i.test(n.arg)) named = true;
      return r;
    }
    return MAYBE;
  };
  const walk = (n, sure, inNot) => {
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
 * path is compared. Returns null when it reaches none of them, or { change, read, print, printNamed }.
 */
function reachOf(words, { place, folders, key }) {
  let q;
  try { q = parseFind(words); } catch (err) {
    if (err instanceof Unreadable) return { change: true };
    throw err;
  }
  const out = { change: false, read: false, print: false, printNamed: false };
  const starts = [];
  for (const r of q.roots.length ? q.roots : ['.']) {
    const at = place(r);
    if (at) for (const abs of at.dirs) starts.push({ abs, typed: at.typed, sure: true });
    else starts.push({ abs: null, typed: r, sure: false });
  }
  if (q.unknownRoots) starts.push({ abs: null, typed: '.', sure: false });
  for (const folder of folders) {
    for (const start of starts) {
      // A starting point zn cannot tell may be the folder that holds zn's own: only a name that points at zn's files counts there.
      const abs = start.abs === null ? folder.replace(/\/[^/]*$/, '') || '/' : start.abs;
      const top = abs.endsWith('/') ? abs : abs + '/';
      for (const [rel, type] of ENTRIES) {
        const full = rel ? folder + '/' + rel : folder;
        const inside = key(full) === key(abs) ? '' : (key(full + '/').startsWith(key(top)) ? full.slice(top.length) : null);
        if (inside === null) continue;
        const steps = inside ? inside.split('/') : [];
        if (steps.length > q.maxdepth) continue;
        const shownAt = (n) => (n === 0 ? start.typed : start.typed.replace(/\/$/, '') + '/' + steps.slice(0, n).join('/'));
        const fileAt = (n, t) => ({ name: n === 0 ? abs.split('/').pop() : steps[n - 1], shown: shownAt(n), type: t });
        let skipped = false;
        for (let n = 0; n < steps.length && !skipped && !q.depthFirst; n++) skipped = evaluate(q.expr, fileAt(n, 'd'), () => {}).pruned;
        if (skipped) continue;
        const see = (kind, named) => {
          if (!start.sure && !named) return;
          // -delete leaves a folder that holds something.
          if (kind === 'delete' ? type === 'f' : kind === 'change') out.change = true;
          else if (kind === 'other') { if (named) out.change = true; } else if (kind === 'read') { if (named && /\.age$/.test(rel)) out.read = true; } else if (kind === 'print') { out.print = true; if (named) out.printNamed = true; }
        };
        const end = evaluate(q.expr, fileAt(steps.length, type), see);
        if (!q.explicit && end.value !== NO) see('print', end.named);
      }
    }
  }
  return out.change || out.read || out.print ? out : null;
}

module.exports = { FIND_PROGRAM_RE, reachOf, commandKind, globMatch, regexMayMatch, _parseFind: parseFind };
