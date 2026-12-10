### Fixed
- The command check now also blocks a shell that runs a download from a process or command substitution when the downloader's name is written with quotes, ANSI-C quoting, a glob or a line continuation.
- The command check now also blocks a pipe-to-shell or a startup-file download when the downloader or the shell is a glob that could name one (such as `/usr/bin/cu?l` or `/bin/s[h]`) or comes from a command substitution, and the check refuses the line instead of expanding the glob on disk.
