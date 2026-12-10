### Fixed
- A project rules file (`.znrules` or `zn.config.json`) that is a named pipe or another special file no longer makes the hooks wait: it is reported as a rules error, so the rules block until it is fixed and the output check answers at once.
