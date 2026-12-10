### Security
- Agent hooks, the output scrubber, `zn run` and the secrets MCP server now always talk to the vault in the account's own
  `~/.zn`. Before, they followed a `ZN_HOME` or `HOME` from the agent's environment, which project settings can set, so a
  vault process started in a folder the project chose could be trusted. `ZN_HOME` still moves the vault for the commands you
  run in your own terminal (`zn unlock`, `zn secret ...`, `zn vault ...`); when it names another folder, hooks print one line
  saying which vault they use.
