### Added
- `zn vault status` now prints a `Key:` line that says which kind of key the vault file is encrypted to:
  `hybrid (ML-KEM-768 + X25519)` for a new vault, or `X25519 only (made by an older version)`. The docs explain
  what this protects and the options for an older vault (there is no in-place migration yet).
