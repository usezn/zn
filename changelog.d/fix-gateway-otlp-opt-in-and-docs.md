### Security
- The Rust gateway (`src/`, not released) no longer exports traces just because `OTEL_EXPORTER_OTLP_ENDPOINT` is set in the environment. Trace export is now opt-in: it starts only when `ZN_OTLP_ENDPOINT` is set to a collector URL, and with it unset the gateway creates no exporter and sends nothing.

### Changed
- The Rust gateway docs now say which messages are inspected (`tools/call` and the A2A task methods; other methods only get secret scrubbing), that the neural check is in shadow mode unless blocking is turned on, and how to switch trace export on.
