### Fixed
- Experimental auto-allow of read-only commands in Claude Code: when the evidence record of a call it would allow cannot be written (the log is damaged, has no write permission or the disk is full), it now lets Claude Code ask you instead of allowing the call without a record. A call that is not allowed is not counted either.
