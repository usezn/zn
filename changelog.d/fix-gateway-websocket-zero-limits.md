### Security
- Experimental Rust gateway (not distributed): `server.ws_max_message_bytes = 0` and `server.ws_max_frame_bytes = 0` are now refused at start. The WebSocket library reads 0 as an exact limit of 0 bytes, so the MCP socket would have refused every non-empty message. The gateway names the key, the value and the allowed range (1 or more).
