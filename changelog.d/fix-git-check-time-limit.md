### Fixed
- The hooks no longer wait without limit for `git` when they check whether a file they are about to write is tracked: after 3 seconds `git` is stopped and the file is treated as tracked.
