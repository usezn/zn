### Fixed
- `zn-gate stats` reports a damaged stats file (empty, not JSON, or not in the stats format) with its path and the next step, and exits with `1`. It no longer shows "Nothing recorded yet" for a damaged file; only a missing file does. The Node and Python packages print the same message.
