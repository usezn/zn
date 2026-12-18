### Fixed
- `zn-gate stats` and `zn-gate report` print their usage errors on stderr instead of stdout, also with `--json`. A wrong option no longer puts text into a stream that a script reads as JSON; stdout stays empty and the exit code is still `2`.
