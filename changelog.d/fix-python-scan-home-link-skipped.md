### Fixed
- `zn-gate-py scan --include-home` no longer skips a home MCP config silently when it is a link that points outside
  your home folder or cannot be followed. The file is still not read, but it is now listed as not scanned with the
  reason (in the text output and in `--json`), and the scan no longer says everything is clean: it reports that the
  scan is incomplete (exit 3, or `--allow-partial` to accept).
