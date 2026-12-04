### Fixed
- `zn-gate uninstall` no longer adds files to the zn home. Its closing check reads what is still set up without starting the hooks, so it no longer creates a decision-log entry (`evidence.jsonl`) or a session state file in `~/.zn`. An existing decision log is kept as it was. The closing text now says a hook was not run, instead of reporting a test that did not happen.
