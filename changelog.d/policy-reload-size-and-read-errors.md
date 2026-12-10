### Fixed
- The Rust gateway no longer reads a policy file bigger than 32 MiB into memory when it loads or hot-reloads policies: it refuses the file with a plain message and keeps the policy that was loaded.
- Permission messages about the policy folder now say "not allowed to read" when zn was reading and "not allowed to write" when it was writing, instead of always saying write.
