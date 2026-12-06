'use strict';

/*
 * The texts a file-writing call carries (the file body, or the old and new text of an edit), as { key, value } entries in the
 * shape the Claude Code adapter uses. The hook runner checks them for secret placeholders the same way for every agent.
 *  lists the argument names to read; a name that is absent or not a string is skipped.
 */
function writeTexts(args, keys) {
  const texts = [];
  if (!args || typeof args !== 'object' || Array.isArray(args)) return texts;
  for (const k of keys) if (typeof args[k] === 'string') texts.push({ key: [k], value: args[k] });
  return texts;
}

module.exports = { writeTexts };
