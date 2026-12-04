### Security
- The Rust gateway no longer prints the SIEM collector's path and query when it cannot reach the collector, nor the full `Origin` header of a rejected WebSocket connection, nor the full address of an upstream MCP WebSocket server. These log lines now show only the scheme and host.
- With `RUST_LOG=trace`, the WebSocket and HTTP libraries no longer print whole messages, tool arguments included, unless `RUST_LOG` names them. The docs now warn that `debug` and `trace` can print message bodies and endpoints.
