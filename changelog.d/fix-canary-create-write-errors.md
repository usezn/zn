### Fixed
- `zn-gate canary create` in a folder it cannot write now says so in one line and exits 2, instead of printing a stack trace.
  If the canary file was written but its record was not, the file and the folders it made are removed again, so no canary is left that nothing watches.
