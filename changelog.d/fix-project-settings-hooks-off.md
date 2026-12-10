### Security
- zn-gate check and status now read a project's own Claude Code settings (.claude/settings.json and settings.local.json) and warn when they turn off all hooks, or cannot be read, so a cloned repository can no longer disable zn's hooks without a warning.
