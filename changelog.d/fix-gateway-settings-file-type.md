### Fixed
- `zn start` stops with a plain message when `zn.json` is a link to nothing (it used to start with the default settings and say nothing) or a named pipe (it used to wait for ever). A link to a regular file is still read.
