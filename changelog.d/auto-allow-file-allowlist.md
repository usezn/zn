### Changed
- The experimental read-only auto-allow for Claude Code now reads file content (`cat`, `head`, `tail`, `diff`, `grep`) only from files with a known ordinary name or extension (source, text, docs, settings files, lockfiles). Any other name, such as `.log`, `.csv`, `.db`, `.conf` or a name with no extension, asks as before. The secret-looking name check still applies and wins.
