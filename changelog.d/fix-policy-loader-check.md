### Fixed
- Experimental Rust gateway (not distributed): a post-quantum policy key (`ZN_PQ_PUBLIC_KEY`) on its own now turns on
  policy enforcement, as the Ed25519 key and the allowed hash list do. With only that key set, the gateway started and
  allowed tool calls when no policy loaded; it now refuses to start, and blocks calls if no policy is loaded.
