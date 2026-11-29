### Changed
- `zn scan` on a folder that does not exist now says `Error: target path not found: <full path>. Check the spelling and the folder you run zn-gate from, then try again.`, the same message and next step as the Python CLI.
- The blocked-command message of the agent hooks no longer ends with the internal rule id (for example `destructive:rm_root_home`). The rule id stays in the evidence log, so `zn why` still names it, and in the machine output of the destructive-command check.
