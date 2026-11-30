### Fixed
- `zn start` no longer falls back silently to built-in defaults when its settings file is missing. It prints a notice that names the folder it searched, and it refuses to start when an earlier run used a settings file, unless `ZN_ALLOW_DEFAULT_SETTINGS=1` is set.
