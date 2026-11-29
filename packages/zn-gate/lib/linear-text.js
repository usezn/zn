'use strict';

// Linear-time replacements for a few regexes that backtrack quadratically on
// long runs of one character (spaces, newlines, '*', '=', '/'). Each returns
// exactly what the regex it replaces returned; test/redos_linear.test.js checks
// that against the old regex on random inputs.

const LINE_BREAKS = new Set(['\n', '\r', '\u2028', '\u2029']);

/** s without the run of characters from `chars` at its end (was s.replace(/[<chars>]+$/, '')). */
function trimTrailing(s, chars) {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1])) end--;
  return s.slice(0, end);
}

/**
 * Unquoted value without its trailing inline comment (was t.replace(/\s+#.*$/, '')):
 * cut at the whitespace before the first " #" whose comment runs to the end of
 * the value without a line break.
 */
function stripInlineComment(t) {
  let from = 0;
  for (let i = t.length - 1; i >= 0; i--) {
    if (LINE_BREAKS.has(t[i])) {
      from = i;
      break;
    }
  }
  const re = /\s#/g;
  re.lastIndex = from;
  const m = re.exec(t);
  return m ? t.slice(0, m.index).trimEnd() : t;
}

/** Lines of s, split at every character a regex treats as a line break. */
function lines(s) {
  return s.split(/[\n\r\u2028\u2029]/);
}

const NPM_AUTH_KEYS = ['_authToken', '_auth', '_password'];

/**
 * [key, value] of an npm auth line (trimmed), or null. Same result as
 * /(?:^|:)(_authToken|_auth|_password)\s*=\s*(\S+)\s*$/ in linear time: the key
 * starts the line or follows a ':' (leftmost first), and the value is the rest
 * of the line after '=', with no whitespace in it.
 */
function npmAuth(line) {
  let lastSpace = -1;
  for (let i = line.length - 1; i >= 0; i--) {
    if (/\s/.test(line[i])) {
      lastSpace = i;
      break;
    }
  }
  const skipSpace = (i) => {
    while (i < line.length && /\s/.test(line[i])) i++;
    return i;
  };
  for (let start = 0; start <= line.length; start = line.indexOf(':', start) + 1) {
    for (const key of NPM_AUTH_KEYS) {
      if (!line.startsWith(key, start)) continue;
      const eq = skipSpace(start + key.length);
      if (line[eq] !== '=') continue;
      const v = skipSpace(eq + 1);
      if (v < line.length && v > lastSpace) return [key, line.slice(v)];
    }
    if (line.indexOf(':', start) < 0) break;
  }
  return null;
}

/**
 * The value after "secret:" on a .znrules line, or null. Same result as
 * /^\s*secret:\s*(.+?)\s*$/.exec(raw)?.[1] in linear time (the lazy group with a
 * trailing \s* backtracked over long runs of spaces).
 */
function znrulesValue(raw) {
  const head = /^\s*secret:/.exec(raw);
  if (!head) return null;
  const rest = raw.slice(head[0].length);
  const t = rest.trim();
  if (t) return /[\n\r\u2028\u2029]/.test(t) ? null : t;
  // Only whitespace: the group takes the last character that is not a line break.
  for (let i = rest.length - 1; i >= 0; i--) if (!LINE_BREAKS.has(rest[i])) return rest[i];
  return null;
}

/** s without the characters of `chars` at both ends (was s.replace(/^[<chars>]+|[<chars>]+$/g, '')). */
function trimBoth(s, chars) {
  let start = 0;
  let end = s.length;
  while (start < end && chars.includes(s[start])) start++;
  while (end > start && chars.includes(s[end - 1])) end--;
  return s.slice(start, end);
}

/** s without the run of whitespace and characters from `extra` at its end (was s.replace(/[<extra>\s]+$/, '')). */
function trimTrailingSpace(s, extra = '') {
  let end = s.length;
  while (end > 0 && (extra.includes(s[end - 1]) || /\s/.test(s[end - 1]))) end--;
  return s.slice(0, end);
}

/** w without the brackets and quotes a shell word keeps around it (was w.replace(/^(?:\$\(|[("'`])+|["'`)]+$/g, '')). */
function trimWordBrackets(w) {
  let start = 0;
  for (;;) {
    if (w.startsWith('$(', start)) start += 2;
    else if (start < w.length && '("\'`'.includes(w[start])) start++;
    else break;
  }
  let end = w.length;
  while (end > start && '"\'`)'.includes(w[end - 1])) end--;
  return w.slice(start, end);
}

/** s without its trailing run of \n, \r or \t escapes written as two characters (was s.replace(/(?:\\[nrt])+$/, '')). */
function trimTrailingEscapes(s) {
  let end = s.length;
  while (end >= 2 && 'nrt'.includes(s[end - 1]) && s[end - 2] === '\\') end -= 2;
  return s.slice(0, end);
}

/** s with every [...] group (no ] inside) replaced by w (was s.replace(/\[[^\]]*\]/g, w)). */
function replaceBrackets(s, w) {
  let out = '';
  let from = 0;
  for (;;) {
    const open = s.indexOf('[', from);
    if (open < 0) break;
    const close = s.indexOf(']', open + 1);
    if (close < 0) break;
    out += s.slice(from, open) + w;
    from = close + 1;
  }
  return out + s.slice(from);
}

module.exports = { LINE_BREAKS, trimTrailing, trimBoth, trimTrailingSpace, trimWordBrackets, trimTrailingEscapes, replaceBrackets, stripInlineComment, lines, npmAuth, znrulesValue };
