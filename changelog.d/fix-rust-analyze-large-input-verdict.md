### Fixed
- `zn analyze` and the `analyze_prompt` MCP tool no longer fail on text over 64 KiB. Text up to 4 MB is checked in full, the same as the Node and Python packages. A text over 4 MB is blocked with the reason `size:oversize` and `truncated: true` instead of returning an error.
