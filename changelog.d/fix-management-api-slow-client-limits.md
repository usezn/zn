### Security
- The management API now bounds the total time a client may take to send a request body, so a client that sends one byte at a time can no longer hold a connection slot indefinitely. The limit is `server.request_body_timeout_secs` (default 60).
- The management API now limits how many connections one client address may hold at once, so a single client can no longer take all of the slots. The limit is `server.max_connections_per_ip` (default 32).
