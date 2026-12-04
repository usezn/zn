'use strict';

// The text of a prompt, for the hooks of the agents that send it as a field of the event (UserPromptSubmit).
// A prompt is a string. A prompt that arrives as a list or an object (a format the agent may adopt) is checked on
// the text it holds, read with the same bounds as the arguments of a tool zn does not know (lib/nest-limits.js).
// A prompt nested deeper or larger than those bounds cannot be read to the end: it is reported as unreadable and the
// hook blocks it, never lets it through. A number, a boolean, null or a missing prompt holds no text to check.

const { MAX_NEST_DEPTH, MAX_NEST_NODES } = require('./nest-limits');

/** {text, unreadable}: text = every string in the value (keys too), one per line; unreadable = the walk was cut short. */
function promptTextOf(value) {
  if (typeof value === 'string') return { text: value, unreadable: false };
  if (value === null || typeof value !== 'object') return { text: '', unreadable: false };
  const parts = [];
  let unreadable = false;
  let nodes = 0;
  const walk = (v, depth) => {
    if (typeof v === 'string') { parts.push(v); return; }
    if (v === null || typeof v !== 'object') return;
    if (++nodes > MAX_NEST_NODES || depth > MAX_NEST_DEPTH) { unreadable = true; return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    for (const [k, x] of Object.entries(v)) { parts.push(k); walk(x, depth + 1); }
  };
  walk(value, 0);
  return { text: parts.join('\n'), unreadable };
}

/** The `input` of a user_prompt event for a raw prompt field. */
function promptInput(raw) {
  const { text, unreadable } = promptTextOf(raw);
  return unreadable ? { prompt: text, promptUnreadable: true } : { prompt: text };
}

module.exports = { promptTextOf, promptInput };
