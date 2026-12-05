### Fixed
- `zn-gate reach --history` in the Python package says a repeated `--json` or `--sarif` was given more than once,
  instead of asking to choose one of the two. Mixing them still gives the choose-one message. Exit code unchanged (2).
