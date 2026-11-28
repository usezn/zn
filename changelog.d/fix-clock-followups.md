### Added
- `evidence pack` summary (`summary.json`) reports the earliest and latest timestamp and the number of records dated earlier than the record before them, which shows when the clock went back. Verification is unchanged.

### Fixed
- `zn-gate stats` in Python ignores days after tomorrow, as the npm package already did, so a wrong clock no longer moves the start of the count.
- Hook post-check deadlines, the DNS lookup budget and the `reach --history` time limit are measured on a monotonic clock, so setting the wall clock back no longer stretches them. Stored timestamps are unchanged.
