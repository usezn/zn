### Fixed
- `zn-gate shield --verbose` now prints the per-request and per-redaction lines on stderr, as the docs describe (stdout stays protocol-only).
- `zn-gate init --wrap-mcp` on a server already wrapped with `--shadow` now switches it to enforce and reports it, instead of saying it is already shielded; `init --revert` still restores the original file.
