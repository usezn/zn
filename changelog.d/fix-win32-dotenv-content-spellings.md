### Security
- On Windows, a `.env` reached through a Git Bash path (`/c/...`, `//c/...`) after a `cd`, or through a Python `zn scan` target in the same spelling, is now checked by its content like the drive form. A Windows device path that names no drive is refused instead of skipped.
