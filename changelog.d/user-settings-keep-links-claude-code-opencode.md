### Fixed
- `zn hooks install` and `uninstall` for Claude Code and OpenCode no longer replace a symlinked settings file (a dotfiles setup) with a regular file. They write through the link to its real file and keep the link, like the other agents, and print one line naming the real file when it is outside your home folder.
