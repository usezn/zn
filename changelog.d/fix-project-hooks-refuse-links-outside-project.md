### Security
- `zn hooks install --project` and `zn hooks uninstall --project` no longer follow a link that a repository ships at an
  agent's project settings path (Claude Code, Codex, Cursor, Antigravity, GitHub Copilot, Gemini CLI, OpenCode). A
  settings file that is a symbolic link or has other hard links, a linked folder on its path, or a path that leaves the
  project is refused with exit 64 before anything is read, backed up or written. Before, a valid JSON file elsewhere on
  the machine could get zn's hooks and a new format, and a full copy of it was left in the project as a backup that
  could be committed. Claude Code's project `.mcp.json` follows the same rule when zn would change it, and
  `zn-gate init --wrap-mcp` now also skips a project config that sits in a linked folder.
