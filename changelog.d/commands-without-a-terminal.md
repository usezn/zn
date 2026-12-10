### Fixed
- The Python `zn-gate` no longer prints a traceback when the program reading its output closes the pipe early (for
  example `zn-gate scan . | head`): it stops quietly with exit code `1`.
- The command line reference and the exit-code page say which commands keep running until you stop them
  (`evidence --ui`, `mcp`, `secrets-mcp`, `shield`) and how `unlock --passphrase-stdin` ends, so a pipeline does not wait on them.
