### Security
- zn-gate no longer writes through a link planted at one of its own state files or at a guessable temporary name. The settings file
  (`config.json`), the stats file (`stats.json`), the hook session state and the team notice are written to a temporary file with a random
  name, created exclusively and without following links, then renamed into place.
- Settings file: a symbolic link or a named pipe at `config.json` is refused with a clear message and nothing is written. A hard link there
  is replaced by a new file; the other name keeps its content.
- Stats file: a symbolic link or a named pipe at `stats.json` is left in place and the stats update is skipped without a message, so a
  command is never held up by its stats. A hard link there is replaced by a new file; the other name keeps its content.
- Hook session state: a symbolic link, a hard link or a named pipe at its name is replaced by a regular file, never followed and never
  waited on.
- Team notice: written the same way as the settings file, but when a link or a pipe is refused the notice is skipped without a message.
- MCP request log (`requests.jsonl`): appended to only when it is a regular file of the current user with a single name, on Windows too. A
  symbolic link, a hard link or a named pipe there is refused and nothing is written; the agent is told that the request could not be
  written to the request log.
- Vault audit log: a named pipe at the log stops the vault at once with "the audit log is not a regular file" instead of waiting.
- MCP pins and the evidence log are opened without blocking, so a named pipe there is refused instead of making zn-gate wait. In the Python
  package this check covers the evidence log only (writing, verifying, packing and exporting it).
