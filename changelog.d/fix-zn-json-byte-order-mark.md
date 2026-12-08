### Fixed
- `zn start` accepts a `zn.json` that starts with a byte order mark (added by some Windows editors and by PowerShell). Before, it reported a misleading syntax error at line 1.
