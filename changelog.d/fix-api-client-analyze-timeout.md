### Fixed
- The Node.js and Python cloud clients now wait 6 s (was 4 s) for the analyze call, since the service can take longer than 4 s on a cold start. The `timeout` option still overrides it. When the client gives up, the error now says the request may still have been processed and counted by the service (Node.js: `err.maybeProcessed`; Python: `CloudTimeoutError`, a `TimeoutError`).
