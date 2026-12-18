### Fixed
- OpenCode 2.x keeps MCP servers under `mcp.servers` instead of directly under `mcp`. The check on MCP tool calls, `zn audit` and its baseline now read both shapes, so a server in a 2.x configuration is checked like one in a 1.x configuration. A `mcp.servers` entry that has a type, command or address of its own is read both as a 1.x server and as a list of 2.x servers, so a server placed next to such a key is not hidden from `zn audit`. The hint printed by `zn hooks install opencode` shows both. The Python package's scan for credentials written in plain text in MCP configuration files finds them under `mcp.servers` as well (it reads the file line by line, so the nesting does not matter); a test now covers it.

### Changed
- The OpenCode page and the compatibility page now describe the `mcp.servers` shape of OpenCode 2.x. OpenCode 2.6.1 is tested end to end with the plugin (see the OpenCode 2.x entry), and `zn audit` reads the 2.x configuration.
