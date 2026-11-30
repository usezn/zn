### Fixed
- `zn run` now passes SIGHUP and SIGQUIT on to the program it runs, as it already did for SIGINT and SIGTERM, so closing the terminal no longer leaves that program running. When the program dies from one of them, the exit code is 129 or 131.
