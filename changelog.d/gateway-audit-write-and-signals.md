### Security
- `zn start` now stops a tool call when its audit record cannot be written (for example when the disk is full or the audit database becomes read-only after start), instead of forwarding it without a record. `audit.require_write` is on by default; set it to `false` (or `ZN_AUDIT_REQUIRE_WRITE=0`) to keep the earlier behavior, where the failure is only logged and counted.

### Fixed
- `zn start` handles SIGTERM, SIGINT and SIGHUP: it stops reading, lets the request in flight finish for up to 5 seconds (otherwise it cancels that request, answers it with a JSON-RPC error and records the refusal in the audit log; a reply the client does not read in that time is recorded as uncertain), closes the audit database (logging an incomplete checkpoint) and exits with 128 plus the signal number. SIGTERM and SIGHUP are handled on Unix only; on Windows only Ctrl+C is handled (exit code 130).
