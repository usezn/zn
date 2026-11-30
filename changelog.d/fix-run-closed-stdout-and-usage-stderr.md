### Fixed
- `zn run` stops the program and exits with 141 when the reader of its output closes early (for example `zn run -- yes | head -1`). It used to keep the program running, so the command never finished.
- `zn-gate stats` and `zn-gate report` print their usage error to stderr, not stdout, also with `--json`. The exit code is still 2.
