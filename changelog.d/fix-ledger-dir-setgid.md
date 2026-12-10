### Fixed
- The evidence ledger folder is always created owner-only (0700), also when it is made under a folder with the setgid bit set, such as a shared temporary folder.
