### Security

- The agent hooks now work out which files a `find` command can match, and refuse one that would delete, change or read zn's own files (the vault, the settings and the audit log in `~/.zn`). A `find` that starts in a known project folder, or one that leaves `~/.zn` out, is decided as before.
