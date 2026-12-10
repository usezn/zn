### Security
- The vault daemon now closes a connection that has not finished its handshake within 5 seconds or sends more than 4 KiB before it, and closes new unauthenticated connections beyond 32 at once; connections that have authenticated are unaffected.
