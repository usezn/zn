### Changed
- The npm and Python packages now print the same message and exit with the same code for `analyze` with no text, an unknown `scan --format`, an unknown `analyze --long-input`, and `stats --days` outside 1 to 90. The npm package exited `1` for `analyze` with no text; it now exits `2`, as the Python package always did. The exit-code table lists `64` (wrong usage for the run and secrets commands) and `2` for the other commands' wrong usage.
- `zn-gate test` with a secret in the text prints `Verdict: FLAGGED` instead of `Verdict: ALLOW`. The exit code stays `1`.

### Fixed
- The `env unshadow` usage line names the backup as `NAME` instead of a made-up placeholder, and `hook` with no agent name says so instead of printing empty quotes. Both keep their exit codes.
