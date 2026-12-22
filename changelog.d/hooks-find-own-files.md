### Security

- The agent hooks now work out which files a `find` command can match, also when its results go to another command, and refuse one that would delete or change zn's own files (the vault, the settings and the audit log in `~/.zn`), or read the vault's key files by name. A `find` that starts in a known project folder, or one that leaves `~/.zn` out, is decided as before. Some `find` commands that start in your home folder or above are refused now: start in the project folder, or name the files it should match.
