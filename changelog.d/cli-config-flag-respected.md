### Fixed
- `zn analyze`, `zn mcp` and `zn shield scan` now honour `--config`. Before, they ignored the settings file you gave and used the default one. A missing or invalid file now stops them with the same clear message as the other commands.
