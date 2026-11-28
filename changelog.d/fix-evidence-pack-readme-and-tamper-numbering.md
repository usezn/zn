### Fixed
- The evidence pack README now gives a Windows command that computes the SHA-256 of every file the pack lists (records file, chain.json, summary.json, controls.md and README.txt), the same files the Linux and macOS command covers.
- `zn-gate evidence --verify` now counts lines from 1 in its Integrity line too: a changed record is reported as "TAMPER DETECTED AT LINE n", the same line number the Details line gives. Before, the Integrity line counted from 0, so the same record showed two different numbers. The JSON output is unchanged.
