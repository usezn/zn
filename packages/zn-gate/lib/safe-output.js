'use strict';
/**
 * One neutraliser for every text zn prints to a terminal or hands to an agent.
 *
 * Text that comes from a repository, a command, a path or a server can carry control characters: an ESC or an
 * OSC sequence (OSC 8 links, OSC 52 clipboard writes) rewrites the terminal, a CR overwrites the line above, and
 * bidi overrides reorder what the reader sees. JSON escaping is transport, not neutralisation: a JSON reader
 * decodes the ESC back into the character, so the characters are replaced before they reach a JSON string.
 *
 * Every listed character becomes a visible escape: \xNN for the code points up to U+00FF and \u{NNNN} above it.
 * The same rule applies to the text output and to the JSON and SARIF output of zn audit and zn scan, so a value
 * reads the same in every format. Line breaks and tabs are escaped too, so one value stays on one line.
 */

const UNSAFE = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/gu;

function escapeChar(c) {
  const cp = c.codePointAt(0);
  return cp <= 0xff ? '\\x' + cp.toString(16).padStart(2, '0') : '\\u{' + cp.toString(16) + '}';
}

/** A string that is safe to print or to hand to an agent: the unsafe characters become visible escapes. */
function safeText(s) {
  return String(s == null ? '' : s).replace(UNSAFE, escapeChar);
}

/**
 * A copy of a JSON-like value with every string (values and keys) passed through safeText. Numbers, booleans and
 * null are kept as they are. Used for the machine formats, which are then serialised with JSON.stringify.
 */
function safeJsonValue(v, depth = 0) {
  if (typeof v === 'string') return safeText(v);
  if (v === null || typeof v !== 'object') return v;
  if (depth > 64) return null; // nothing real nests this deep; the value is dropped rather than copied raw
  if (Array.isArray(v)) return v.map((x) => safeJsonValue(x, depth + 1));
  const out = {};
  for (const k of Object.keys(v)) out[safeText(k)] = safeJsonValue(v[k], depth + 1);
  return out;
}

/**
 * A path shown to the user: the home folder as ~, a secret inside it masked (the same redactor as the scan
 * lines), then the safe-text rules. Missing-path errors and ledger messages go through it.
 */
function safePathText(p) {
  return safeText(require('./rules').redactSecrets(String(p == null ? '' : p)).sanitized);
}

function shownPath(p) {
  const os = require('os');
  const path = require('path');
  let s = String(p == null ? '' : p);
  const home = os.homedir();
  if (home && home !== '~' && (s === home || s.startsWith(home + path.sep) || s.startsWith(home + '/'))) s = '~' + s.slice(home.length);
  return safePathText(s);
}

module.exports = { safeText, safeJsonValue, safePathText, shownPath };
