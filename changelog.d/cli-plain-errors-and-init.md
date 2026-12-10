### Fixed
- `zn init` no longer overwrites a `zn.json` that already exists: it says so and exits with `1`. A permission error while writing the file now reads as one plain line instead of a raw operating system error.
- `zn analyze` prints one plain line, and exits with `1`, when its input is a folder or is not valid UTF-8 text, instead of a raw error.
- `zn mcp` run by hand in a terminal, or with its input closed before the client says hello, now explains that an MCP client (your coding agent) starts it and where to read how to set it up.
