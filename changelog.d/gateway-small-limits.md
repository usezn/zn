### Fixed
- The legacy Rust gateway now limits the state a policy can keep (entries, key and value size), queues at most 64 policy folder change notices, and drops idle addresses from its rate limiter.
