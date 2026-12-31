### Security
- The experimental Rust gateway (not shipped in the packages) blocks a tenant whose stored role it does not recognise, and names the tenant in the log. Before, a damaged or mistyped role, `blocked` included, gave normal user access.
