### Fixed
- `scan`, `analyze`, `evidence` and `export` refuse a value option given without a value (for example `scan --format` or `evidence --output`) with exit 2, instead of ignoring it.
- `zn-gate scan` refuses more than one folder with exit 2 and names them, instead of scanning only the first one and exiting 0.
- `zn-gate check` no longer says an agent is protected when its hook could not be run (for example on Windows without Git Bash): it reports the agent as not protected and says how to fix it.
