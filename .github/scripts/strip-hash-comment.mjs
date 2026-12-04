// Removes a trailing `# comment` from one line of shell or YAML text, as the shell does: a `#` starts a
// comment only outside single and double quotes, when it is not escaped with a backslash, and when it is
// at the start of the line or after whitespace. A `#` inside a word (`a#b`) or inside quotes is text.
// Returns the line without the comment and without the whitespace that separated it from the text.
export function stripHashComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (c === '\\') { i++; continue; } // the next character is escaped (also inside double quotes)
    if (quote === '"') {
      if (c === '"') quote = null;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).replace(/\s+$/, '');
  }
  return line;
}
