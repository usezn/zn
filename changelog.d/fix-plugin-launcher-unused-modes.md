### Removed
- The plugin launcher no longer has the `secrets-mcp` and `zn-gate-mcp` modes or the plugin API key handling (`ZN_PLUGIN_API_KEY`). The plugin has registered no MCP server and had no options since 1.14.0, so nothing started them. A key can no longer reach the launcher through that variable.

### Fixed
- The README, the data-flow diagram text and the package README no longer say that the Claude Code plugin has an API key option for cloud prompt analysis; it has none.
- The plugin README documents `node scripts/zn-launch.js check [agent]`, which verifies the installation and never blocks.
