### Fixed
- `zn reach` and `zn check` no longer hang when a named pipe sits where an agent settings file is expected. Settings files are now opened without blocking, and only regular files are read.
