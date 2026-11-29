### Fixed
- The agent hooks no longer refuse reading a public key (`.pub`) when punctuation follows it, such as a comma or a semicolon; private keys stay blocked.
- The destructive-command rules read a long s (U+017F) as `s` in PowerShell and cmd command names and flags, as the Python package already did.
