### Fixed
- `zn-gate scan --format json` in the Python package now shows file and skipped-folder paths relative to the current directory with forward slashes, as the npm package does, instead of absolute paths.
- The Python command-line tool no longer loads the evidence export and pack modules when it starts, which brings the start-up cost of an unknown command (such as `zn-gate hook`) back to the 1.17.0 level.
