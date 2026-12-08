### Fixed
- `zn start` stops with a plain message when another gateway is already running with the same data folder (the folder of the audit database). Before, the second start rewrote the MCP WebSocket token file, so the file no longer matched the token the first gateway had printed. The files of the running gateway are now left alone.
