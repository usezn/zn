// Removes a trailing `# comment` from one line of SHELL text, as the shell does (for YAML values use stripYamlComment): a `#` starts a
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

// Removes a trailing `# comment` from a YAML value (the text after `key:` or `- `), as YAML does. A value
// that starts with a quote is a quoted scalar: its end is the closing quote ('' escapes a quote inside single
// quotes, a backslash escapes inside double quotes) and a comment is only what follows it. In a plain
// scalar a quote is ordinary text (`Don't deploy`) and a comment starts at the first `#` after whitespace.
// Returns the value without the comment and without surrounding whitespace.
export function stripYamlComment(value) {
  const text = value.replace(/^\s+/, '');
  const q = text[0];
  let from = 0;
  if (q === "'" || q === '"') {
    for (let i = 1; i < text.length; i++) {
      if (q === '"' && text[i] === '\\') { i++; continue; }
      if (text[i] === q) {
        if (q === "'" && text[i + 1] === "'") { i++; continue; }
        from = i + 1;
        break;
      }
    }
  }
  for (let i = from; i < text.length; i++) {
    if (text[i] === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).replace(/\s+$/, '');
  }
  return text.replace(/\s+$/, '');
}

// Same for a whole `key: value` mapping line: the key (plain or quoted) is kept, the value loses its comment.
export function stripYamlLineComment(line) {
  const m = line.match(/^(\s*(?:"[^"]*"|'[^']*'|[^:#"'\s][^:#]*?)\s*:)(\s.*|)$/);
  if (m) {
    const v = stripYamlComment(m[2]);
    return v ? m[1] + ' ' + v : m[1];
  }
  // Not a mapping line: keep the indentation (callers match on it). A list item `- text` is read after its dash,
  // and its text may itself be a `key: value`.
  const ws = line.match(/^\s*/)[0];
  const rest = line.slice(ws.length);
  const item = rest.match(/^(-\s+)(.*)$/);
  if (item) {
    const inner = stripYamlLineComment(item[2]);
    return inner ? ws + item[1] + inner.replace(/^\s+/, '') : ws + '-';
  }
  const v = stripYamlComment(rest);
  return v ? ws + v : '';
}
