### Changed
- The experimental Rust gateway (not shipped in the packages) moves to jsonwebtoken 11. A sign-in token whose header has `crit` or `jwk` is now refused, and a blank JWT secret set from code accepts no token.
