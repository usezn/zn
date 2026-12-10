### Fixed
- `zn-gate reach --history` (npm and Python) keeps its time limit and its reported `elapsed_ms` when the system clock is set forward or back during the run, instead of stopping early or never stopping.
