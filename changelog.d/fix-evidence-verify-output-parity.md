### Fixed
- `zn-gate evidence --verify` now gives the same report in the Node and the Python package when the log fails: it goes to stderr (an intact chain still goes to stdout), shows the log path and the record count, uses the same wording, and says how many records were verified out of how many when the last record is incomplete. Exit codes are unchanged: 0 for an intact chain, 1 otherwise.
