### Security
- Experimental Rust gateway (not distributed): the file-access rule covers `.env` files with any ending again, such as `.envrc`, `.env_local`, `.env_production` and `.env2`. `.environment` still does not count.
- Experimental Rust gateway (not distributed): a `ZN_POLICY_HASHES` that is empty, or holds only commas and spaces, keeps the policy hash list of the settings file instead of replacing it with an empty one.
- Experimental Rust gateway (not distributed): while any managed rule is on, `zn analyze` and prompt analysis refuse JSON arguments that repeat a key, as the gateway already does for requests.
### Fixed
- Experimental Rust gateway (not distributed): very long lines with many provider key prefixes, interpreter names or `printf` stages are now read much faster, with the same results.
