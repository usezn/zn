### Fixed
- The text a file-writing tool sends (Gemini CLI write_file and replace, GitHub Copilot CLI create and edit, Antigravity and ZCode write and edit tools) now goes through the same secret-placeholder check as the Claude Code Write and Edit tools, not only the file path.
