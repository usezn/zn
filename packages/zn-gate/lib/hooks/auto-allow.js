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
 * absolute or parent path, a hidden or secret-looking name, an extra field in the call, an error) gets no answer, so
 * Claude Code asks as it always does. This module never denies and never rewrites a call.
 *
 * The list is narrower than the read-only programs the rules know: a program is here only if no option of it writes a
 * file or starts another program.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PROGRAMS = new Set(['ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'stat', 'diff', 'grep', 'egrep', 'fgrep', 'echo']);
// Fields Claude Code puts in a Bash call. Any other field (dangerouslyDisableSandbox, a future one) means no auto-allow.
const BASH_FIELDS = new Set(['command', 'description', 'timeout', 'run_in_background']);
// A word: bare characters, a '...' without a backslash, or a "..." without $, backtick, backslash or ! (nothing expands).
const WORD_RE = /(?:[A-Za-z0-9_.\/:@=,%+-]+|'[^'\\\n\r]*'|"[^"\\\n\r$`!]*")+/y;
const HIDDEN_RE = /(^|[\/=])\.[^\/.]/;
const SENSITIVE_RE = /secret|credential|passw|token|private|\.pem|\.key|\.p12|\.pfx|id_(?:rsa|dsa|ecdsa|ed25519)|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.env/i;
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

/** True when the command is one plain call of a read-only program. */
function isReadOnlyCommand(command) {
  const words = wordsOf(command);
  if (!words || !words.length) return false;
  // The program is a bare name: not quoted, not a path.
  if (!/^[a-z]+$/.test(words[0]) || !PROGRAMS.has(words[0])) return false;
  for (const w of words.slice(1)) {
    const v = unquote(w);
    if (v.startsWith('/') || v.startsWith('~') || v.includes('..') || v.includes('\\')) return false;
    if (HIDDEN_RE.test(v) || SENSITIVE_RE.test(v)) return false;
  }
  return true;
}

/**
 * Whether the event (a normalized Claude Code Bash call, already passed by the zn rules) may be allowed without a prompt.
 * Never throws: a problem is a "no".
 */
function isSafeCall(ev) {
  try {
    if (!ev || ev.tool !== 'bash' || ev.toolName !== 'Bash' || !ev.input) return false;
    const ti = ev.raw && ev.raw.tool_input;
    if (!ti || typeof ti !== 'object' || Array.isArray(ti)) return false;
    if (Object.keys(ti).some((k) => !BASH_FIELDS.has(k))) return false;
    if (ev.raw.tool_input.run_in_background === true) return false;
    return isReadOnlyCommand(ti.command);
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
 * Local only, nothing is sent. Best effort: a problem never changes the answer. ZN_STATS=off turns the counting off too.
 */
function countAllowed(sessionId, znDir, now = Date.now()) {
  try {
    if (String(process.env.ZN_STATS || '').toLowerCase() === 'off' && !znDir) return false;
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

module.exports = { PROGRAMS, isReadOnlyCommand, isSafeCall, enabledIn, countAllowed, wordsOf };
