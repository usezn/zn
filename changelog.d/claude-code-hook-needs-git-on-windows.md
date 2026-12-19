### Fixed
- On Windows, `zn hooks install claude-code` now warns when Git for Windows is missing: Claude Code runs hooks through Git Bash, so without it the hook cannot start and zn checks nothing. The install still succeeds and the warning says where to get Git for Windows and to run `zn-gate check` afterwards.
