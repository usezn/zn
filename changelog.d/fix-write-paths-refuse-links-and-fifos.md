### Security
- zn-gate now writes its own state files with one stricter rule. The settings file, the stats file, the hook session state, the team notice and the
  MCP request log are written through a temporary file with a random name, created exclusively and without following links, then renamed into place; a
  link or a special file at a settings or stats file is refused with a clear message, and the hook session state replaces such an entry instead of
  following it. The request log is only appended to when it is a regular file of the current user with a single name. The same files, the audit log and
  the evidence log are opened without blocking and checked first, so a named pipe in their place makes zn-gate stop with a clear message
  ("not a regular file") in both the npm and the Python package, instead of waiting.
