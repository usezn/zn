### Fixed
- The organization policy files in `~/.zn` (`org-policy.json`, `team.json`, the upload state) are now written with the shared atomic writer: a temporary file left behind by an interrupted write is removed on the next write, and the data is flushed before the rename.
- The vault audit log takes a lock file while it appends a record, so a second process that tries to write to the same log fails with a clear error instead of forking the hash chain. A lock left by a process that no longer exists is recovered automatically.
