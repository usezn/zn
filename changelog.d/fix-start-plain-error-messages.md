### Changed
- `zn start` stops with a clear message when `ZN_PORT` is not a valid port number, the same way it already stops for an invalid on/off value. Before, it ignored the value with a warning and listened on a different port. An empty `ZN_PORT` still counts as not set.

### Fixed
- When AWS KMS cannot be reached, `zn start` says so in plain words (cannot reach AWS KMS, no AWS credentials, access refused, key not found) instead of "dispatch failure".
- When `data/models.db` is a folder or `data/vectors` is a file, `zn start` says which one is in the way and to move it, instead of suggesting a permissions fix.
- `zn start` now checks that it can listen on its address before it creates the audit database and the first admin key file, so a start that fails on the address leaves no files behind.
