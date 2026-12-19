### Changed
- The plugin repository build takes an optional `--source-dir` (a copy of the `plugins` folder) so its manifest and hook checks can be tested against broken files. Without it the build reads the same files as before and its output is unchanged.
