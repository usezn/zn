### Fixed
- `zn-gate reach` says when `--json` or `--sarif` was given more than once, instead of asking to choose between the two. The exit code is still 2.
- `zn-gate shield --shadow` no longer says that a tool whose schema is too deep or too large to check was "not passed on". Shadow mode passes it on unchecked, and the message says so. Normal mode is unchanged.
