### Changed
- `zn start` now keeps the files it generates (audit database, generated API key and WebSocket token, `data/` and `policies_bin/`) in a per-project folder under `~/.zn/gateway/` instead of the folder you start it from. Files already in the project folder keep being used, and paths you set with `--db-path`, `ZN_DB_PATH`, `audit.db_path` or `engine.policy_dir` are honoured.

### Fixed
- A `zn start` that fails (for example because the port is taken) no longer leaves a new API key file, database or data folder behind.
- The Ready box and the `zn dashboard` error now name the API key file, and the "No allowed policy hashes configured" warning is shown once at start instead of on every command.
