'use strict';

/**
 * Experimental, off by default: skip the permission prompt for the few commands that are certainly read-only.
 *
 * Claude Code runs the PermissionRequest hook only when it is about to ask the person. zn answers "allow" there when
 *   1. the person turned this on (`"hooks": {"autoAllow": true}` in the account's ~/.zn/config.json; never an
 *      environment variable and never a project file, because both can be set by the project the agent works in),
 *   2. the zn rules passed the call as they do for PreToolUse (no block, no question, no rewrite, no notice), and
 *   3. the call is a single `Bash` command from the short read-only list below, with plain arguments.
 * Anything else (another tool, an unknown program, a pipe, a redirect, a substitution, a quote that could expand, an
 * absolute or parent path, a hidden or secret-looking name, an option that is not on the program's list, a recursive
 * search, a call that would read standard input or follow a growing file, a path that leads out of the project through
 * a symlink, a PATH that could run a program from the project, an extra field in the call, an error) gets no answer,
 * so Claude Code asks as it always does. This module never denies and never rewrites a call.
 *
 * The list is narrower than the read-only programs the rules know: a program is here only if every option it is
 * allowed to have neither writes a file, nor starts another program, nor reads a file the person did not name, nor
 * walks a folder tree. Options are checked against a per-program list, so a path cannot hide inside one (`-f/etc/x`,
 * `--file=/x`): the only option values allowed are plain numbers.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// For each program: short flags (no value), short options that take a number, long flags, long options that take a number,
// and the least number of file names it must be given (so it never reads standard input).
const SPECS = {
  ls: { short: 'aAbcdFghiklmnopqrstuxX1CGLHSUv', num: '', long: ['all', 'almost-all', 'human-readable', 'classify', 'directory', 'reverse', 'size', 'inode', 'no-group', 'numeric-uid-gid', 'group-directories-first', 'color'], longNum: [], min: 0 },
  pwd: { short: 'LP', num: '', long: [], longNum: [], min: 0 },
  cat: { short: 'AbeEnstTuv', num: '', long: ['number', 'number-nonblank', 'show-all', 'show-ends', 'show-tabs', 'squeeze-blank'], longNum: [], min: 1 },
  head: { short: 'qvz', num: 'nc', long: ['quiet', 'silent', 'verbose'], longNum: ['lines', 'bytes'], min: 1, digits: true },
  tail: { short: 'qvz', num: 'nc', long: ['quiet', 'silent', 'verbose'], longNum: ['lines', 'bytes'], min: 1, digits: true },
  wc: { short: 'clmwL', num: '', long: ['lines', 'words', 'bytes', 'chars', 'max-line-length'], longNum: [], min: 1 },
  stat: { short: 'Lft', num: '', long: ['dereference', 'file-system', 'terse'], longNum: [], min: 1 },
  diff: { short: 'qsuiEbwBacyN', num: 'UC', long: ['brief', 'report-identical-files', 'ignore-case', 'ignore-all-space', 'ignore-space-change', 'ignore-blank-lines', 'text', 'side-by-side', 'new-file'], longNum: ['unified', 'context'], min: 2 },
  grep: null, egrep: null, fgrep: null,
  echo: { short: 'neE', num: '', long: [], longNum: [], min: 0, noPaths: true },
};
// grep, egrep and fgrep: the pattern counts as one of the two words. No -e, -f, -d, -D, -r, -R and no --include and the like:
// a search never walks a folder, never takes its patterns from a file and never reads standard input.
SPECS.grep = {
  short: 'iIvwxcLlonqsbHhTEFGaz', num: 'ABCm',
  long: ['ignore-case', 'no-ignore-case', 'invert-match', 'word-regexp', 'line-regexp', 'count', 'files-without-match', 'files-with-matches', 'only-matching', 'quiet', 'silent',
    'no-messages', 'byte-offset', 'with-filename', 'no-filename', 'line-number', 'initial-tab', 'text', 'extended-regexp', 'fixed-strings', 'basic-regexp', 'color'],
  longNum: ['max-count', 'after-context', 'before-context', 'context'], min: 2,
};
SPECS.egrep = SPECS.grep;
SPECS.fgrep = SPECS.grep;

const PROGRAMS = new Set(Object.keys(SPECS));
// Fields Claude Code puts in a Bash call. Any other field (dangerouslyDisableSandbox, a future one) means no auto-allow.
const BASH_FIELDS = new Set(['command', 'description', 'timeout', 'run_in_background']);
// A word: bare characters, a '...' without a backslash, or a "..." without $, backtick, backslash or ! (nothing expands).
const WORD_RE = /(?:[A-Za-z0-9_.\/:@=,%+-]+|'[^'\\\n\r]*'|"[^"\\\n\r$`!]*")+/y;
const HIDDEN_RE = /(^|[\/=])\.[^\/.]/;
const SENSITIVE_RE = /secret|credential|passw|token|private|\.pem|\.key|\.p12|\.pfx|id_(?:rsa|dsa|ecdsa|ed25519)|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.env/i;
const NUMBER_RE = /^[+-]?[0-9]{1,9}$/;
const MAX_COMMAND = 2000;
const MAX_WORDS = 40;
const MAX_SESSIONS = 200;

/** The value of a word with its quotes taken off. */
function unquote(word) {
  return word.replace(/'([^']*)'|"([^"]*)"/g, (_, a, b) => (a !== undefined ? a : b));
}

/** The words of a command, or null when it is anything but plain words separated by spaces. */
function wordsOf(command) {
  if (typeof command !== 'string' || !command || command.length > MAX_COMMAND) return null;
  const out = [];
  let i = 0;
  while (i < command.length) {
    if (command[i] === ' ' || command[i] === '\t') { i++; continue; }
    WORD_RE.lastIndex = i;
    const m = WORD_RE.exec(command);
    if (!m || m.index !== i) return null;
    i += m[0].length;
    // A word ends at a space, a tab or the end: a glued operator, glob or expansion character makes the command unread.
    if (i < command.length && command[i] !== ' ' && command[i] !== '\t') return null;
    out.push(m[0]);
    if (out.length > MAX_WORDS) return null;
  }
  return out;
}

/** True when a name or path is hidden, secret-looking, absolute, in the home folder or goes up a folder. */
function badName(v) {
  return v.startsWith('/') || v.startsWith('~') || v.includes('..') || v.includes('\\') || HIDDEN_RE.test(v) || SENSITIVE_RE.test(v);
}

/**
 * Reads the arguments of one program against its list. Returns the file names (and the pattern of a grep), or null when any
 * option is not on the list, an option value is not a plain number, or an option is glued to anything else.
 */
function operandsOf(program, args) {
  const spec = SPECS[program];
  const operands = [];
  for (let i = 0; i < args.length; i++) {
    const v = unquote(args[i]);
    if (v === '--' || v === '-') return null;
    if (v.startsWith('--')) {
      const eq = v.indexOf('=');
      const name = eq === -1 ? v.slice(2) : v.slice(2, eq);
      if (eq === -1) {
        if (!spec.long.includes(name)) return null;
      } else if (!spec.longNum.includes(name) || !NUMBER_RE.test(v.slice(eq + 1))) return null;
      continue;
    }
    if (v.startsWith('-')) {
      const cluster = v.slice(1);
      // head -5, tail -20: a bare number.
      if (spec.digits && /^[0-9]{1,9}$/.test(cluster)) continue;
      if (spec.num.includes('A') && /^[0-9]{1,9}$/.test(cluster)) continue;
      for (let j = 0; j < cluster.length; j++) {
        const c = cluster[j];
        if (spec.short.includes(c)) continue;
        if (!spec.num.includes(c)) return null;
        // An option with a number: the rest of the word, or the next word. It ends the cluster.
        const rest = cluster.slice(j + 1);
        if (rest) { if (!NUMBER_RE.test(rest)) return null; } else {
          const next = args[++i] === undefined ? null : unquote(args[i]);
          if (next === null || !NUMBER_RE.test(next)) return null;
        }
        break;
      }
      continue;
    }
    operands.push(v);
  }
  return operands;
}

/** realpath of an existing path, or null when it does not exist (a command on a missing file only fails). */
function realOrNull(p) {
  try { return fs.realpathSync(p); } catch (_) { return null; }
}

function inside(root, p) {
  return p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/**
 * True when the command is one plain call of a read-only program. With cwd, every file name is also followed through symlinks:
 * the real file must stay inside the project folder and must not be hidden or secret-looking itself.
 */
function isReadOnlyCommand(command, cwd) {
  const words = wordsOf(command);
  if (!words || !words.length) return false;
  // The program is a bare name: not quoted, not a path.
  if (!/^[a-z]+$/.test(words[0]) || !PROGRAMS.has(words[0])) return false;
  const program = words[0];
  const spec = SPECS[program];
  const operands = operandsOf(program, words.slice(1));
  if (!operands || operands.length < spec.min) return false;
  if (operands.some(badName)) return false;
  if (spec.noPaths || program === 'pwd') return true;
  // grep's first operand is the pattern, not a file.
  const files = /grep$/.test(program) ? operands.slice(1) : operands;
  if (cwd) {
    const root = realOrNull(cwd);
    if (!root) return false;
    for (const f of files) {
      const real = realOrNull(path.resolve(cwd, f));
      if (real === null) continue;
      if (!inside(root, real)) return false;
      // A file-reading program gets regular files only: a folder (diff . sub, cat .), a device, a fifo or a socket is a no.
      if (program !== 'ls') { try { if (!fs.statSync(real).isFile()) return false; } catch (_) { return false; } }
      const rel = path.relative(root, real);
      if (rel && badName(rel.split(path.sep).join('/'))) return false;
    }
  }
  return true;
}

/**
 * True when a bare program name could run something the project controls: a PATH entry that is empty, relative, or inside the
 * project folder (by its name or after symlinks). The check cannot know the person's shell functions or aliases; those are the
 * person's own, and a project cannot define them for a hook that runs outside the project's shell.
 */
function pathIsRisky(cwd, env) {
  const value = env && typeof env.PATH === 'string' ? env.PATH : (env && typeof env.Path === 'string' ? env.Path : '');
  if (!value || typeof cwd !== 'string' || !cwd) return true;
  const roots = [path.resolve(cwd)];
  const realRoot = realOrNull(cwd);
  if (realRoot) roots.push(realRoot);
  for (const entry of value.split(path.delimiter)) {
    if (!entry || !path.isAbsolute(entry)) return true;
    const candidates = [path.resolve(entry)];
    const real = realOrNull(entry);
    if (real) candidates.push(real);
    if (candidates.some((c) => roots.some((r) => inside(r, c)))) return true;
  }
  return false;
}

/**
 * Whether the event (a normalized Claude Code Bash call, already passed by the zn rules) may be allowed without a prompt.
 * env is the environment the shell will inherit (default: this process). Never throws: a problem is a "no".
 */
function isSafeCall(ev, env = process.env) {
  try {
    if (!ev || ev.tool !== 'bash' || ev.toolName !== 'Bash' || !ev.input) return false;
    const ti = ev.raw && ev.raw.tool_input;
    if (!ti || typeof ti !== 'object' || Array.isArray(ti)) return false;
    if (Object.keys(ti).some((k) => !BASH_FIELDS.has(k))) return false;
    if (ev.raw.tool_input.run_in_background === true) return false;
    if (typeof ev.cwd !== 'string' || !ev.cwd) return false;
    if (!isReadOnlyCommand(ti.command, ev.cwd)) return false;
    return !pathIsRisky(ev.cwd, env);
  } catch (_) {
    return false;
  }
}

/** Whether the account turned auto-allow on. Only the literal true counts. */
function enabledIn(hooksConfig) {
  return !!hooksConfig && typeof hooksConfig === 'object' && hooksConfig.autoAllow === true;
}

/**
 * Counts one auto-allowed call for the session, in <zn folder>/auto-allow.json: {sessions: {<hash of the session id>: n}}.
 * Local only, nothing is sent. Best effort: a problem never changes the answer. ZN_STATS=off turns the counting off too,
 * whichever folder is given.
 */
function countAllowed(sessionId, znDir, now = Date.now()) {
  try {
    if (String(process.env.ZN_STATS || '').toLowerCase() === 'off') return false;
    const dir = znDir || require('../stats').znHome();
    const file = path.join(dir, 'auto-allow.json');
    let data = { sessions: {} };
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed.sessions === 'object' && parsed.sessions !== null && !Array.isArray(parsed.sessions)) data = parsed;
    } catch (_) { /* none yet, or unreadable: start again */ }
    const key = crypto.createHash('sha256').update(String(sessionId || 'unknown')).digest('hex').slice(0, 16);
    const cur = data.sessions[key] && typeof data.sessions[key].n === 'number' ? data.sessions[key] : { n: 0 };
    data.sessions[key] = { n: cur.n + 1, last: now };
    const keys = Object.keys(data.sessions);
    if (keys.length > MAX_SESSIONS) {
      keys.sort((a, b) => (data.sessions[a].last || 0) - (data.sessions[b].last || 0));
      for (const k of keys.slice(0, keys.length - MAX_SESSIONS)) delete data.sessions[k];
    }
    fs.mkdirSync(dir, { recursive: true });
    require('../broker/files').writeFileAtomic(file, JSON.stringify(data), 0o600);
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = { PROGRAMS, isReadOnlyCommand, isSafeCall, pathIsRisky, enabledIn, countAllowed, wordsOf };
