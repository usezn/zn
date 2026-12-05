### Fixed
- `zn mcp` now answers a request line larger than its 16 MiB limit with a JSON-RPC error that carries the request's `id` (code -32600), so the client gets a verdict-style error at once instead of waiting for a timeout. When the id cannot be read, the reply has a null id, as before.
