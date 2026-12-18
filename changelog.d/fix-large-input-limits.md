### Fixed
- An event over 32 MiB that zn-gate cannot read now says what the limit is and asks for less at once, instead of telling the user to reinstall the hooks.
- `zn-gate scan` of the Python package stops reading one file after 10 seconds and reports the lines it did not check (rule `scan:time_limit`), instead of running for minutes on a file of a million short lines.

### Changed
- The docs list the nesting limits of the Node.js hooks (64 levels before a tool runs, 6 for the arguments of an unknown tool, 256 for a tool output) next to the Python package's own.
