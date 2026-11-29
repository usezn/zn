### Fixed
- `zn-gate stats` now says when `~/.zn/stats.json` exists but cannot be read (damaged, not JSON, or written by a newer version) instead of "Nothing recorded yet". The line goes to stderr, the file's content is never printed, and the command still exits 0. The npm and Python packages print the same line.
