### Security
- The hooks now stop the agent from editing Antigravity's MCP configuration (`.agents/mcp_config.json`, `~/.gemini/config/mcp_config.json` and `~/.gemini/antigravity/mcp_config.json`), as they already do for its hook and settings files; reading stays allowed.
