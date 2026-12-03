### Security
- The Rust gateway names the post-quantum key exchange preference of its TLS library directly, so a
  dependency change can no longer turn it off. Outbound TLS offers X25519MLKEM768 first, and a test checks it.
