### Fixed
- `zn-gate check --hooks` no longer marks a project hook of Antigravity as broken when the hook starts fine. It judges the command the way Antigravity runs it (split on spaces, no shell), as the self-check of `zn hooks install` does.
- `zn-gate init` replaces a usezn Claude Code marketplace that points at another plugin tag: it removes it and adds the current one. When Claude Code still refuses ("source does not match"), zn prints the exact three commands to run.
