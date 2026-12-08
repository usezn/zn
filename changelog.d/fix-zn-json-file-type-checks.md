### Fixed
- `zn start` stops with a clear message when `zn.json` is a link that points to nothing, instead of silently using the default settings. It also refuses a `zn.json` that is a folder, a named pipe or another special file, and never waits on a named pipe.
