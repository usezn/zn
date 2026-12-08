### Fixed
- The evidence log path was fixed when the library was first loaded, so a process that changed `ZN_HOME`, `HOME` or
  `USERPROFILE` afterwards still wrote to the old folder. It is now read each time it is used, through the same function
  as stats, pins, the vault and the config (`ZN_HOME` first, then the current home folder). Where files live by default
  does not change. The test runner now runs every test with its own `HOME`, `USERPROFILE` and `ZN_HOME`, and a new test
  checks that a hook run under a changed home leaves the account's own `~/.zn/evidence.jsonl` untouched.
