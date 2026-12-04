### Fixed
- The prompt check in Claude Code, Codex and ZCode now reads a prompt that arrives as a list or an object, not only as plain text. A secret inside it is blocked like a pasted one, and a prompt nested too deeply to read to the end is blocked with a message instead of being passed unchecked.
