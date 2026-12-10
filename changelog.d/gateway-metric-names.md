### Changed
- The Rust gateway (experimental and not distributed, you only run it if you build `src/` yourself) now serves eleven `/metrics` series as `zn_...` instead of `zn_zn_...` (for example `zn_tool_calls_total` instead of `zn_zn_tool_calls_total`). Rename any query or alert that used the old names.
