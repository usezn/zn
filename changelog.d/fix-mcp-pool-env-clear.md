### Security
- The Rust gateway no longer passes its own environment to the MCP servers it starts. A server now sees only a small set of variables (PATH, HOME, language and temp folder settings) plus the ones set for it in its configuration, so `ZN_API_KEY` and `ZN_DB_KEY` stay out of its reach.
