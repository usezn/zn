### Changed
- **If you set `ZN_HOME` to keep zn's folder somewhere else, read this before upgrading.** Agent hooks, the output
  scrubber, `zn run` and the secrets MCP server now always use the vault in your account's own `~/.zn`, whatever `ZN_HOME`
  or `HOME` the agent's environment holds. `ZN_HOME` still moves the vault for the commands you run yourself in a terminal
  (`zn unlock`, `zn secret ...`, `zn vault ...`), so a vault kept only in that folder is no longer seen by your agents:
  unlock or create the vault in `~/.zn` (run `zn unlock` in a terminal without `ZN_HOME`). When `ZN_HOME` names another
  folder, the hooks print one line saying which vault they use.
