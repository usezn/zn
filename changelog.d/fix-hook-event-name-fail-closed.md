### Security
- Claude Code, Codex and Cursor hooks no longer let a call through unchecked when the event arrives without a readable name (the field is missing, null or renamed). The runner now checks such a call by its content, a command or tool call before it runs and a prompt as a prompt, on every install, including project installs and the plugin, instead of passing it with a note.
