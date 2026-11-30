### Fixed
- When a call from GitHub Copilot CLI, ZCode, Gemini CLI or Antigravity cannot be read to the end (arguments nested too deep, too many values, or a `file:` address), the block message now gives the same cause and the same next step in all four, instead of a shorter text that also suggested a format change.
