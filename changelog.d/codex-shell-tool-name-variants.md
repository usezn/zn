### Fixed
- The Codex hook now checks a shell command whatever the tool is called. A call named `shell`, `bash` or any other name that carries a command was passed without the command being read; it is now judged like a `Bash` call and blocked when the command is blocked. MCP tools and `apply_patch` are checked as before.
