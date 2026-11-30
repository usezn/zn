### Security
- When the project rules file (`zn.config.json` or `.znrules`) cannot be read or holds an invalid pattern, the hook no longer treats tool output as clean: the agent is told the custom patterns were not checked, and zn prints one line on stderr. Commands were already blocked in that case.
