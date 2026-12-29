### Fixed
- npm: a hook setting written with a space around its value, such as `"egressCheck": "deny "`, was accepted without a note and then not applied: the default was used. It is now the value it names.
- npm: `mcpPinning` in `~/.zn/config.json` was not read when the file starts with a byte order mark, as some Windows editors write it, or when the file is broken. It is now read in the first case. In the second, changed MCP tools are blocked until the file is fixed, as the hooks already use their strictest settings then.
- npm: `zn-gate doctor` said that a broken settings file has no effect, and called one with a byte order mark broken. It now says what the hooks do with the file.
