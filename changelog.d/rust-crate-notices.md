### Added
- `THIRD_PARTY_NOTICES-rust.md` lists the Rust crates linked into the `zn` crate, with each licence and the licence texts the crates ship. A new check fails a pull request that changes `Cargo.lock` without regenerating it with `python3 scripts/gen-rust-notices.py`.
