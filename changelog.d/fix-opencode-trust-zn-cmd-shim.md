### Fixed
- On Windows, OpenCode's `secrets` server defined as a bare `zn` (which runs `zn.cmd`) is now trusted when that `zn.cmd` is the npm shim of the running zn-gate package, instead of failing closed. A `zn.cmd` that points anywhere else, or that is not a plain shim, is still refused.
