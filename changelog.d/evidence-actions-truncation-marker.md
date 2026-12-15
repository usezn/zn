### Added
- `zn-gate evidence actions` has `--max-rows N` to raise the 50,000-row cap on exported actions.

### Fixed
- A cut-off `evidence actions` export is now marked TRUNCATED in the file, recorded in the signed statement, reported by `--verify-export` and ends with exit code 3, so a partial export cannot pass as a complete one. The first and last timestamps now describe the exported rows, with separate signed `matched_first_timestamp` and `matched_last_timestamp` for every match.
