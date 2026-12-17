### Fixed
- OpenCode 2.x keeps MCP servers under `mcp.servers` instead of directly under `mcp`. The check on MCP tool calls, `zn audit` and its baseline now read both shapes, so a server in a 2.x configuration is checked like one in a 1.x configuration. The hint printed by `zn hooks install opencode` shows both.

### Changed
- The OpenCode page and the compatibility page now say that OpenCode 2.x is not covered: it does not run plugins written for 1.x, and in our run on 2.6.1 zn-gate's OpenCode plugin was not loaded. The tested version stays 1.19.3.
