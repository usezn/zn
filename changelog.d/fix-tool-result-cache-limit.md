### Fixed
- The Rust gateway's tool result cache now holds at most `caching.max_entries` results (default 1000) and removes expired results as new ones are stored, instead of growing for as long as the gateway runs.
