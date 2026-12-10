### Fixed
- The Python package's `zn-gate version` now refuses an unknown option with exit code 2 and a message on stderr, as the npm package does. Before, it printed the version and exited 0.
- `zn-gate --frobnicate` (an unknown option before any command) now exits with code 2 in the npm package, as in the Python package and as `docs/cli.md` describes for unknown options. Before, it exited 1.
