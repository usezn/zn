### Fixed
- The Rust gateway's restricted-command rule no longer refuses a long option that is spelled like a restricted word: `docker run --rm`, `docker ps --format` and `git log --format=%h` pass, while the commands `rm` and `format` themselves are still refused.
