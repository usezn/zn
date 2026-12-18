### Fixed
- Experimental auto-allow of read-only commands in Claude Code: a Bash call whose `run_in_background` is anything other than missing or `false` (for example the text `"true"`) now lets Claude Code ask you, as a background run always did. A request that names no project folder now asks too, instead of checking the folder the hook process runs in.
