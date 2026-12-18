### Fixed
- The exit code pages and the `hook` command reference say how `zn-gate hook` really blocks: most agents read a deny answer on standard output and the hook exits `0`; it exits `2` only when the event cannot be read. CI authors should read the answer, not only the exit code.
