### Security
- The command check now refuses a line when reading the `$'...'` text inside it hits a limit (a long variable expansion before it, too many commands), and applies every rule to the decoded text, so a delete, a download piped to a shell or a startup-file write hidden in `bash -c $'...'` is no longer allowed after a long padding.
