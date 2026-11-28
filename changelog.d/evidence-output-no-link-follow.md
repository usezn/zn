### Security
- `evidence --export --output FILE` no longer writes through a symbolic link (or a Windows junction) at that path. It refuses the link with exit code 2, says so in plain words, and leaves the file the link points to unchanged. A regular file at the path is still replaced, as before.
