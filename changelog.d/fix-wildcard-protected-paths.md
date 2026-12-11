### Security
- A protected path written with a wildcard in one of its folder names, or with a wildcard right after a backslash separator, is now judged like the written-out path, for reads and writes, in PowerShell and in a POSIX shell. This covers the agents' plugin and settings folders, zn's own folder and the credential folders; wildcards in the project and in ordinary folders are unchanged.
