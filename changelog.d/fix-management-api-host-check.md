### Security
- The Rust gateway's management API and MCP WebSocket now refuse requests whose `Host` header is not a loopback name (or, for another bind address, that address or a name in the new `server.allowed_hosts` list), with status 421 before the API key is checked. This is a second layer against DNS rebinding.
